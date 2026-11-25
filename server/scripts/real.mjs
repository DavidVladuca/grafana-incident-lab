// CLI behind the real:* npm scripts: node server/scripts/real.mjs <up|down|status|images>
//   up      create the kind cluster "prod" on the step 1 network, build and load the images, deploy the in-cluster agent, WinterGear
//           (Postgres, shop-api), the payment providers, the load generator and lab-operator. Safe to run again.
//           Needs the observability stack (npm run obs:up).
//   down    delete the cluster (the observability stack is untouched)
//   status  what is running in the cluster
//   images  build the images (the cluster loads them in `up`)
// Node only (no bash), so it works on Windows.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { RELEASE_VERSIONS } from '../sim/releases.ts';
import { ensureEnv, loadEnv, serverDir } from './lib.mjs';
import { Cluster, checkDocker, checkKubectl, ensureKind, fail, readText, realDir, run } from './real-lib.mjs';

const cmd = process.argv[2];
ensureEnv();
const env = loadEnv();
const CLUSTER = 'prod';
const NETWORK = 'lab-net';
const repoRoot = join(serverDir, '..');
const extras = {};

function render(text) {
  // a pod restarts when its mounted config changes: the config text hash goes into the pod template
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return text.replace(/@@CONTENT_HASH@@/g, hash).replace(/@@([A-Z0-9_]+)@@/g, (m, k) => (k in extras ? extras[k] : k in env ? env[k] : fail(`${m} is not defined in server/.env.example`)));
}

function docker(argv) {
  const r = run('docker', argv);
  if (r.code !== 0) fail(`docker ${argv.slice(0, 2).join(' ')} failed:\n${r.err || r.out}`);
  return r.out.trim();
}

/** Build every image the cluster runs from our own code. Tags of shop-api are display versions; nothing else about the release shows. */
function buildImages() {
  const built = [];
  for (const [release, version] of Object.entries(RELEASE_VERSIONS)) {
    const tag = `registry.wintergear.example/shop-api:${version}`;
    console.log(`  building ${tag}`);
    docker(['build', '-q', '-t', tag, '--build-arg', `NODE_IMAGE=${env.REAL_NODE_IMAGE}`, '--build-arg', `RELEASE=${release}`, '--build-arg', `VERSION=${version}`, join(realDir, 'shop-api')]);
    built.push(tag);
  }
  console.log('  building payments-mock');
  docker(['build', '-q', '-t', 'payments-mock:local', '--build-arg', `NODE_IMAGE=${env.REAL_NODE_IMAGE}`, join(realDir, 'payments-mock')]);
  built.push('payments-mock:local');
  // lab-operator imports the shared contract, so assemble a build context with the same layout as the repository
  const ctx = join(realDir, '.build', 'operator');
  rmSync(ctx, { recursive: true, force: true });
  mkdirSync(join(ctx, 'server', 'real'), { recursive: true });
  mkdirSync(join(ctx, 'server', 'sim'), { recursive: true });
  mkdirSync(join(ctx, 'src', 'sim'), { recursive: true });
  cpSync(join(realDir, 'operator'), join(ctx, 'server', 'real', 'operator'), { recursive: true });
  cpSync(join(realDir, 'db'), join(ctx, 'server', 'real', 'db'), { recursive: true });
  cpSync(join(serverDir, 'sim', 'releases.ts'), join(ctx, 'server', 'sim', 'releases.ts'));
  cpSync(join(repoRoot, 'src', 'sim', 'contract.ts'), join(ctx, 'src', 'sim', 'contract.ts'));
  cpSync(join(realDir, 'operator', 'Dockerfile'), join(ctx, 'Dockerfile'));
  console.log('  building lab-operator');
  docker(['build', '-q', '-t', 'lab-operator:local', '--build-arg', `NODE_IMAGE=${env.REAL_NODE_IMAGE}`, ctx]);
  built.push('lab-operator:local');
  extras.IMAGE_ID_PAYMENTS = docker(['image', 'inspect', '--format', '{{.Id}}', 'payments-mock:local']).slice(-12);
  extras.IMAGE_ID_OPERATOR = docker(['image', 'inspect', '--format', '{{.Id}}', 'lab-operator:local']).slice(-12);
  return built;
}

function applyDir(cluster, dir, only) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.yaml')).sort()) {
    if (only && !only(f)) continue;
    const text = readText(join(dir, f));
    if (text.startsWith('# create-only')) {
      const r = cluster.kubectl(['create', '-f', '-'], { input: render(text) });
      if (r.code !== 0 && !/AlreadyExists/.test(r.err)) throw new Error(`kubectl create ${f}: ${r.err}`);
      console.log(`  created ${f} (objects that exist are left as they are)`);
      continue;
    }
    cluster.apply(render(text));
    console.log(`  applied ${f}`);
  }
}

/** Make the shop's payment providers reachable by the names the shop uses (payments-primary.example, ...). */
function patchCoreDns(cluster) {
  const cm = JSON.parse(cluster.kubectlOrThrow(['-n', 'kube-system', 'get', 'configmap', 'coredns', '-o', 'json']));
  const corefile = cm.data.Corefile.split('\n').filter((l) => !l.includes('rewrite name payments-')).join('\n');
  const rules = ['primary', 'secondary'].map((p) => `    rewrite name payments-${p}.example payments-${p}.lab-system.svc.cluster.local`).join('\n');
  const next = corefile.replace('    ready\n', `    ready\n${rules}\n`);
  if (next === cm.data.Corefile) return;
  cm.data.Corefile = next;
  cluster.apply(JSON.stringify(cm));
  cluster.kubectlOrThrow(['-n', 'kube-system', 'rollout', 'restart', 'deployment/coredns']);
}

function k6Script(cluster) {
  const file = join(realDir, 'loadgen', 'traffic.js');
  extras.K6_SCRIPT_HASH = createHash('sha256').update(readText(file)).digest('hex').slice(0, 12);
  const yaml = cluster.kubectlOrThrow(['-n', 'lab-system', 'create', 'configmap', 'k6-script', `--from-file=traffic.js=${file}`, '--dry-run=client', '-o', 'yaml']);
  cluster.apply(yaml);
}

async function up() {
  const dockerInfo = checkDocker(Number(env.REAL_DOCKER_MIN_GIB));
  if (dockerInfo.memGiB < Number(env.REAL_DOCKER_RECOMMENDED_GIB)) {
    console.log(`Note: Docker Desktop has ${dockerInfo.memGiB.toFixed(1)} GiB; ${env.REAL_DOCKER_RECOMMENDED_GIB} GiB is recommended (enough for the incident 1 paths, not for every path).`);
  }
  checkKubectl(env);
  const kind = await ensureKind(env);
  if (run('docker', ['network', 'inspect', NETWORK]).code !== 0) fail(`The Docker network ${NETWORK} does not exist. Start the observability stack first: npm run obs:up`);
  console.log('Building images ...');
  const images = buildImages();
  const cluster = new Cluster(kind, CLUSTER);
  if (!cluster.exists()) {
    console.log('Creating the kind cluster (the first run pulls the node image, a few minutes) ...');
    cluster.create(readText(join(realDir, 'kind-config.yaml')), env.KIND_NODE_IMAGE, NETWORK);
  } else console.log('Cluster exists.');
  console.log('Loading images into the cluster ...');
  for (const image of images) cluster.loadImage(image);
  if (process.argv.includes('--reset')) {
    cluster.kubectl(['-n', 'wintergear', 'delete', 'deployment/shop-api', 'configmap/shop-api-config', 'statefulset/pgbouncer', 'configmap/pgbouncer-config', '--ignore-not-found']);
    cluster.kubectl(['-n', 'lab-system', 'delete', 'deployment/k6', '--ignore-not-found']);
  }
  console.log('Deploying ...');
  applyDir(cluster, join(realDir, 'k8s'), (f) => f < '50');
  k6Script(cluster);
  applyDir(cluster, join(realDir, 'k8s'), (f) => f >= '50');
  patchCoreDns(cluster);
  for (const name of ['otel-agent', 'payments-primary', 'payments-secondary', 'lab-operator']) await cluster.waitDeployment('lab-system', name, 240);
  console.log('Waiting for Postgres ...');
  cluster.kubectlOrThrow(['-n', 'wintergear', 'rollout', 'status', 'statefulset/postgres', '--timeout=240s']);
  console.log(`\nCluster ready. Context: kind-${CLUSTER}. Control API: http://127.0.0.1:4410 (lab-operator)`);
}

async function down() {
  checkDocker();
  const kind = await ensureKind(env);
  const cluster = new Cluster(kind, CLUSTER);
  if (cluster.exists()) cluster.delete();
  console.log('Cluster deleted.');
}

function status() {
  const cluster = new Cluster('kind', CLUSTER);
  for (const ns of ['wintergear', 'lab-system']) {
    console.log(`\n== ${ns}`);
    console.log(cluster.kubectl(['-n', ns, 'get', 'pods,deployments,statefulsets', '-o', 'wide']).out);
  }
}

switch (cmd) {
  case 'up':
    await up();
    break;
  case 'down':
    await down();
    break;
  case 'status':
    status();
    break;
  case 'images':
    buildImages();
    break;
  default:
    console.error('usage: real.mjs <up|down|status|images>');
    process.exit(2);
}
