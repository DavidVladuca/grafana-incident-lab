// CLI behind the real:* npm scripts: node server/scripts/real.mjs <up|down|status|images> [--dummy]
//   up      create the kind cluster "prod" on the step 1 network, build and load the images, deploy the in-cluster agent
//           (and, from item 3, WinterGear itself). Safe to run again. Needs the observability stack (npm run obs:up).
//   down    delete the cluster (the observability stack is untouched)
//   status  what is running in the cluster
//   images  build the images and load them into the cluster
// Node only (no bash), so it works on Windows.
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ensureEnv, loadEnv } from './lib.mjs';
import { Cluster, checkDocker, checkKubectl, ensureKind, fail, readText, realDir, run } from './real-lib.mjs';

const cmd = process.argv[2];
const args = process.argv.slice(3);
ensureEnv();
const env = loadEnv();
export const CLUSTER = 'prod';
export const NETWORK = 'lab-net';

export function render(text) {
  // a pod restarts when its mounted config changes: the config text hash goes into the pod template
  const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return text.replace(/@@CONTENT_HASH@@/g, hash).replace(/@@([A-Z0-9_]+)@@/g, (m, k) => (k in env ? env[k] : fail(`${m} is not defined in server/.env.example`)));
}

function applyDir(cluster, dir, only) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.yaml')).sort()) {
    if (only && !only(f)) continue;
    cluster.apply(render(readText(join(dir, f))));
    console.log(`  applied ${f}`);
  }
}

/** Make the shop's payment providers reachable by the names the shop uses (payments-primary.example, ...). */
function patchCoreDns(cluster) {
  const cm = JSON.parse(cluster.kubectlOrThrow(['-n', 'kube-system', 'get', 'configmap', 'coredns', '-o', 'json']));
  const corefile = cm.data.Corefile;
  if (corefile.includes('payments-primary.example')) return;
  const rules = ['primary', 'secondary'].map((p) => `    rewrite name payments-${p}.example payments-${p}.wintergear.svc.cluster.local`).join('\n');
  cm.data.Corefile = corefile.replace('    ready\n', `    ready\n${rules}\n`);
  cluster.apply(JSON.stringify(cm));
  cluster.kubectlOrThrow(['-n', 'kube-system', 'rollout', 'restart', 'deployment/coredns']);
}

async function up() {
  const docker = checkDocker(Number(env.REAL_DOCKER_MIN_GIB));
  if (docker.memGiB < Number(env.REAL_DOCKER_RECOMMENDED_GIB)) {
    console.log(`Note: Docker Desktop has ${docker.memGiB.toFixed(1)} GiB; ${env.REAL_DOCKER_RECOMMENDED_GIB} GiB is recommended (enough for the incident 1 paths, not for every path).`);
  }
  checkKubectl(env);
  const kind = await ensureKind(env);
  if (run('docker', ['network', 'inspect', NETWORK]).code !== 0) fail(`The Docker network ${NETWORK} does not exist. Start the observability stack first: npm run obs:up`);
  const cluster = new Cluster(kind, CLUSTER);
  if (!cluster.exists()) {
    console.log('Creating the kind cluster (the first run pulls the node image, a few minutes) ...');
    cluster.create(readText(join(realDir, 'kind-config.yaml')), env.KIND_NODE_IMAGE, NETWORK);
  } else console.log('Cluster exists.');
  console.log('Deploying ...');
  applyDir(cluster, join(realDir, 'k8s'), (f) => !f.startsWith('90-'));
  patchCoreDns(cluster);
  if (args.includes('--dummy')) {
    cluster.apply(render(readText(join(realDir, 'k8s', '90-dummy.yaml'))));
    console.log('  applied the dummy deployment (item 2 check)');
  }
  await cluster.waitDeployment('lab-system', 'otel-agent', 180);
  console.log('\nCluster ready. Context: kind-' + CLUSTER);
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
  default:
    console.error('usage: real.mjs <up|down|status> [--dummy]');
    process.exit(2);
}
