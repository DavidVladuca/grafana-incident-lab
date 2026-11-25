// Capacity spike (step 5, item 1): can this machine carry the real backend at the generator's traffic levels?
//   npm run real:spike [-- --case x5 --keep --seconds 120]
// Creates a throwaway kind cluster ("lab-spike") with a minimal Node API and Postgres, runs k6 in the cluster at the
// target rates, samples CPU and memory per container, prints a table and writes server/real/spike/last-result.json.
// Deletes the cluster afterwards unless --keep. Nothing here is part of the game.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEnv } from './lib.mjs';
import { Cluster, checkDocker, checkKubectl, ensureKind, fail, realDir, run, sleep } from './real-lib.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const seconds = Number(opt('seconds', 120));
const only = opt('case', null);
const env = loadEnv();
const NS = 'wintergear';
const IMAGE = 'spike-api:local';

// Cases: ×1 is the generator's baseline (400 req/s, about 20 checkouts/s); ×5 is the full mix; "x5-lite" keeps checkout
// at its absolute rate (100/s, above the 50 req/s admission limit) and scales browsing down.
const CASES = [
  { id: 'x1', replicas: 2, rate: 400, checkout: 20 },
  { id: 'x5', replicas: 4, rate: 2000, checkout: 100 },
  { id: 'x5-otel', replicas: 4, rate: 2000, checkout: 100, otel: true },
  { id: 'x5-half', replicas: 4, rate: 1000, checkout: 100 },
  { id: 'x5-lite', replicas: 4, rate: 500, checkout: 100 },
].filter((c) => !only || c.id === only);

const docker = checkDocker();
const kubectl = checkKubectl(env);
const kind = await ensureKind(env);
console.log(`Docker ${docker.version}: ${docker.memGiB.toFixed(1)} GiB, ${docker.cpus} CPUs · kubectl ${kubectl} · kind ${env.KIND_VERSION}`);

const cluster = new Cluster(kind, 'lab-spike');
if (cluster.exists()) cluster.delete();

const kindConfig = `kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
`;

const pgYaml = `
apiVersion: v1
kind: Namespace
metadata: { name: ${NS} }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: postgres, namespace: ${NS} }
spec:
  replicas: 1
  selector: { matchLabels: { app: postgres } }
  template:
    metadata: { labels: { app: postgres } }
    spec:
      containers:
        - name: postgres
          image: ${env.POSTGRES_IMAGE}
          args: ["-c", "max_connections=200", "-c", "shared_buffers=256MB"]
          env:
            - { name: POSTGRES_USER, value: shop }
            - { name: POSTGRES_PASSWORD, value: shop }
            - { name: POSTGRES_DB, value: shop }
          readinessProbe: { exec: { command: ["pg_isready", "-h", "127.0.0.1", "-U", "shop"] }, periodSeconds: 2 }
---
apiVersion: v1
kind: Service
metadata: { name: postgres, namespace: ${NS} }
spec: { selector: { app: postgres }, ports: [{ port: 5432 }] }
`;

const apiYaml = (replicas, otel) => `
apiVersion: apps/v1
kind: Deployment
metadata: { name: shop-api, namespace: ${NS} }
spec:
  replicas: ${replicas}
  selector: { matchLabels: { app: shop-api } }
  template:
    metadata: { labels: { app: shop-api } }
    spec:
      containers:
        - name: shop-api
          image: ${IMAGE}
          imagePullPolicy: Never
          env: [{ name: PGHOST, value: postgres }, { name: POOL, value: "10" }, { name: OTEL, value: "${otel ? 1 : 0}" }, { name: OTEL_ENDPOINT, value: "http://otel-agent.lab-system:4318" }]
          ports: [{ containerPort: 8080 }]
          resources: { limits: { memory: 1Gi, cpu: "1" } }
          readinessProbe: { httpGet: { path: /healthz, port: 8080 }, periodSeconds: 2 }
---
apiVersion: v1
kind: Service
metadata: { name: shop-api, namespace: ${NS} }
spec: { selector: { app: shop-api }, ports: [{ port: 80, targetPort: 8080 }] }
`;

const agentYaml = `
apiVersion: v1
kind: ConfigMap
metadata: { name: otel-agent, namespace: lab-system }
data:
  config.yaml: |
    receivers: { otlp: { protocols: { http: { endpoint: 0.0.0.0:4318 } } } }
    processors: { batch: {} }
    exporters: { nop: {} }
    service:
      pipelines:
        metrics: { receivers: [otlp], processors: [batch], exporters: [nop] }
        traces: { receivers: [otlp], processors: [batch], exporters: [nop] }
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: otel-agent, namespace: lab-system }
spec:
  replicas: 1
  selector: { matchLabels: { app: otel-agent } }
  template:
    metadata: { labels: { app: otel-agent } }
    spec:
      containers:
        - name: otel-agent
          image: ${env.OTEL_AGENT_IMAGE}
          args: ["--config=/etc/otel/config.yaml"]
          volumeMounts: [{ name: c, mountPath: /etc/otel }]
      volumes: [{ name: c, configMap: { name: otel-agent } }]
---
apiVersion: v1
kind: Service
metadata: { name: otel-agent, namespace: lab-system }
spec: { selector: { app: otel-agent }, ports: [{ port: 4318 }] }
`;

const seedSql = `
CREATE TABLE inventory (sku int PRIMARY KEY, name text, price int, quantity bigint DEFAULT 100000000);
INSERT INTO inventory SELECT g, 'item ' || g, 40 + g % 200 FROM generate_series(1, 5000) g;
CREATE TABLE reservations (id bigserial PRIMARY KEY, sku int, status text);
INSERT INTO reservations (sku, status) SELECT 1 + g % 5000, (ARRAY['held','confirmed','released'])[1 + g % 3] FROM generate_series(1, 200000) g;
CREATE INDEX reservations_sku_status_idx ON reservations (sku, status);
ANALYZE;
`;

function parseCrictl(text) {
  // CONTAINER NAME CPU % MEM DISK INODES
  const out = {};
  for (const line of text.split(/\r?\n/).slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 5) continue;
    const mem = c[3];
    const n = parseFloat(mem);
    const mib = /GB$/i.test(mem) ? n * 1024 : /MB$/i.test(mem) ? n : /kB$/i.test(mem) ? n / 1024 : n / 1048576;
    out[c[1]] = { cpu: parseFloat(c[2]), memMiB: mib };
  }
  return out;
}
function dockerTotals() {
  const r = run('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}']);
  let memMiB = 0;
  const per = {};
  for (const l of r.out.trim().split(/\r?\n/)) {
    const [name, cpu, mem] = l.split('|');
    const m = mem.split('/')[0].trim();
    const n = parseFloat(m);
    const mib = /GiB/.test(m) ? n * 1024 : /MiB/.test(m) ? n : /KiB/.test(m) ? n / 1024 : n / 1048576;
    memMiB += mib;
    per[name] = { cpu: parseFloat(cpu), memMiB: mib };
  }
  return { memMiB, per };
}

const results = [];
try {
  console.log('Creating kind cluster (first run pulls the node image, a few minutes) ...');
  cluster.create(kindConfig, env.KIND_NODE_IMAGE);
  console.log('Building the spike image ...');
  const b = run('docker', ['build', '-t', IMAGE, '--build-arg', `NODE_IMAGE=${env.REAL_NODE_IMAGE}`, join(realDir, 'spike', 'app')]);
  if (b.code !== 0) throw new Error(b.err);
  cluster.loadImage(IMAGE);
  console.log('Starting Postgres and seeding ...');
  cluster.apply(pgYaml);
  await cluster.waitDeployment(NS, 'postgres');
  const seed = cluster.kubectl(['-n', NS, 'exec', '-i', 'deploy/postgres', '--', 'psql', '-U', 'shop', '-d', 'shop', '-v', 'ON_ERROR_STOP=1'], { input: seedSql });
  if (seed.code !== 0) throw new Error(seed.err);
  cluster.kubectlOrThrow(['create', 'namespace', 'lab-system']);
  cluster.kubectlOrThrow(['-n', 'lab-system', 'create', 'configmap', 'k6-script', `--from-file=traffic.js=${join(realDir, 'spike', 'traffic.js')}`]);
  const k6Image = env.K6_IMAGE;

  for (const c of CASES) {
    console.log(`\n=== ${c.id}: ${c.replicas} replicas, ${c.rate} req/s total, ${c.checkout} checkouts/s, ${seconds}s ===`);
    if (c.otel) cluster.apply(agentYaml);
    cluster.apply(apiYaml(c.replicas, c.otel));
    if (c.otel) await cluster.waitDeployment('lab-system', 'otel-agent');
    await cluster.waitDeployment(NS, 'shop-api');
    await sleep(3000);
    cluster.kubectl(['-n', 'lab-system', 'delete', 'job', 'k6', '--ignore-not-found']);
    cluster.apply(`
apiVersion: batch/v1
kind: Job
metadata: { name: k6, namespace: lab-system }
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: k6
          image: ${k6Image}
          args: ["run", "/s/traffic.js"]
          env:
            - { name: RATE, value: "${c.rate}" }
            - { name: CHECKOUT, value: "${c.checkout}" }
            - { name: DURATION, value: "${seconds}s" }
          volumeMounts: [{ name: s, mountPath: /s }]
      volumes: [{ name: s, configMap: { name: k6-script } }]
`);
    // sample while k6 runs
    const samples = [];
    const end = Date.now() + (seconds + 40) * 1000;
    while (Date.now() < end) {
      await sleep(10000);
      const phase = cluster.kubectl(['-n', 'lab-system', 'get', 'job', 'k6', '-o', 'jsonpath={.status.succeeded}{.status.failed}']).out.trim();
      if (phase) break;
      const cr = run('docker', ['exec', cluster.nodeContainer, 'crictl', 'stats']);
      if (cr.code === 0) samples.push({ crictl: parseCrictl(cr.out), docker: dockerTotals() });
    }
    const log = cluster.kubectl(['-n', 'lab-system', 'logs', 'job/k6']).out;
    const m = log.match(/SPIKE_RESULT (.+)/);
    const steady = samples.slice(2); // skip ramp-up
    const peak = (pick) => Math.max(0, ...steady.map(pick));
    const sumNames = (s, re) => Object.entries(s.crictl).filter(([k]) => re.test(k)).reduce((a, [, v]) => ({ cpu: a.cpu + v.cpu, mem: a.mem + v.memMiB }), { cpu: 0, mem: 0 });
    const r = {
      case: c, k6: m ? JSON.parse(m[1]) : null, k6LogTail: m ? undefined : log.slice(-600),
      shopApiPerPodCpuPctPeak: peak((s) => Math.max(0, ...Object.entries(s.crictl).filter(([k]) => k === 'shop-api').map(([, v]) => v.cpu))),
      shopApiPerPodMemMiBPeak: peak((s) => Math.max(0, ...Object.entries(s.crictl).filter(([k]) => k === 'shop-api').map(([, v]) => v.memMiB))),
      postgresCpuPctPeak: peak((s) => sumNames(s, /^postgres$/).cpu),
      postgresMemMiBPeak: peak((s) => sumNames(s, /^postgres$/).mem),
      k6CpuPctPeak: peak((s) => sumNames(s, /^k6$/).cpu),
      agentCpuPctPeak: peak((s) => sumNames(s, /^otel-agent$/).cpu),
      agentMemMiBPeak: peak((s) => sumNames(s, /^otel-agent$/).mem),
      k6MemMiBPeak: peak((s) => sumNames(s, /^k6$/).mem),
      kindNodeCpuPctPeak: peak((s) => s.docker.per[cluster.nodeContainer]?.cpu ?? 0),
      kindNodeMemMiBPeak: peak((s) => s.docker.per[cluster.nodeContainer]?.memMiB ?? 0),
      dockerAllContainersMemMiBPeak: peak((s) => s.docker.memMiB),
      samples: steady.length,
    };
    results.push(r);
    const k = r.k6;
    if (k) {
      console.log(`  achieved: ${Object.entries(k.rates).map(([p, v]) => `${p} ${(v.count / seconds).toFixed(1)}/s (p95 ${v.p95.toFixed(0)} ms)`).join(' · ')}`);
      if (k.failed > 0.05) console.log('  WARNING: more than 5% of requests failed, the numbers below are not a capacity measurement');
      console.log(`  dropped iterations: ${k.dropped} · failed ${(k.failed * 100).toFixed(2)}%`);
    } else console.log('  k6 produced no result:', r.k6LogTail);
    console.log(`  shop-api per pod peak: ${r.shopApiPerPodCpuPctPeak.toFixed(0)}% of one core, ${r.shopApiPerPodMemMiBPeak.toFixed(0)} MiB · postgres ${r.postgresCpuPctPeak.toFixed(0)}% CPU, ${r.postgresMemMiBPeak.toFixed(0)} MiB · k6 ${r.k6CpuPctPeak.toFixed(0)}% CPU, ${r.k6MemMiBPeak.toFixed(0)} MiB` + (c.otel ? ` · agent ${r.agentCpuPctPeak.toFixed(0)}% CPU, ${r.agentMemMiBPeak.toFixed(0)} MiB` : ''));
    console.log(`  kind node: ${r.kindNodeCpuPctPeak.toFixed(0)}% of ${docker.cpus} cores (one core = 100%), ${r.kindNodeMemMiBPeak.toFixed(0)} MiB · all Docker containers (incl. the lab stack): ${r.dockerAllContainersMemMiBPeak.toFixed(0)} MiB of ${(docker.memGiB * 1024).toFixed(0)} MiB`);
  }
  const out = join(realDir, 'spike', 'last-result.json');
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), docker, kubectl, kind: env.KIND_VERSION, seconds, results }, null, 2));
  console.log(`\nWrote ${out}`);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  if (!flag('keep')) cluster.delete();
}
if (process.exitCode) fail('Spike failed.');
