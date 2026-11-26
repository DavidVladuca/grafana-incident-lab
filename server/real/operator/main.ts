// lab-operator: the real backend's control API. It implements telemetry-sim's control API (POST /run, GET|PUT /state, PUT /scenario,
// POST /scenario/preset/:name, POST /stop, GET /health) by reconciling a SystemState into the cluster, the database and the load generator.
// Every field it accepts is a real operation: a rollout, a scale, a ConfigMap change. Item 3 of step 5 implements release, memoryLeak,
// replicas, memoryMiB, poolPerReplica, sqlTimeoutSec and paymentProvider; changing any other field is answered with HTTP 501.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import pg from 'pg';

import { INITIAL_STATE, PRESET_NAMES, STATE_FIELDS, presetScenario, validateScenario, validateState, type Scenario, type SystemState } from '../../../src/sim/contract.ts';
import { RELEASE_VERSIONS } from '../../sim/releases.ts';
import { Kube } from './k8s.ts';

const { Client } = pg;
type DbClient = InstanceType<typeof Client>;
const WG = 'wintergear';
const LAB = 'lab-system';
const kube = new Kube();
const PORT = Number(process.env.OPERATOR_PORT ?? 4410);
const WARMUP_MINUTES = Number(process.env.WARMUP_MINUTES ?? 10);
const KUBECTL_IMAGE = process.env.KUBECTL_IMAGE ?? 'registry.k8s.io/kubectl:v1.36.1';
const SEED_RESERVATIONS = Number(process.env.SEED_RESERVATIONS ?? 250000);
const PG_HOST = process.env.PGHOST ?? `postgres.${WG}.svc.cluster.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fields the operator can apply to the running cluster so far. Everything else must equal what is deployed. */
const SUPPORTED = new Set<string>(['release', 'memoryLeak', 'replicas', 'memoryMiB', 'poolPerReplica', 'sqlTimeoutSec', 'paymentProvider', 'indexPresent', 'postgresMaxConnections', 'dbSize', 'pgBouncer', 'paymentFlow', 'paymentGuard', 'paymentIdempotency', 'cache', 'admissionRps', 'clientBackoff', 'restartEveryMin']);
const DB_SIZES = { standard: { cpu: '4', memory: '1Gi' }, large: { cpu: '8', memory: '2Gi' } } as const;
const INDEX_NAME = 'reservations_sku_status_idx';

interface Transition {
  kind: string;
  fields: string[];
  description: string;
  durationSec: number;
}

const previousState = (start: SystemState): SystemState => ({ ...start, release: 'legacy', memoryLeak: false });

function newRunId(nowMs: number): string {
  const d = new Date(nowMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return `r-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

// ------------------------------------------------------------------------------------------------ the run
interface Run {
  id: string;
  token: number;
  phase: 'resetting' | 'warming' | 'running' | 'failed';
  startedAt: number;
  warmupEndsAt: number | null;
  error: string | null;
}
let run: Run | null = null;
let counter = 0;
let state: SystemState | null = null;
let scenario: Scenario | null = null;
let transitions: Transition[] = [];
let lastApplyAt = 0;
let working = 0; // operations in progress
let clientBackoff = false; // customers' retry behaviour; the load generator reads it from GET /client-config

async function track<T>(fn: () => Promise<T>): Promise<T> {
  working++;
  try {
    return await fn();
  } finally {
    working--;
  }
}

// ------------------------------------------------------------------------------------------------ cluster operations
function shopConfig(s: SystemState) {
  return { poolPerReplica: s.poolPerReplica, sqlTimeoutSec: s.sqlTimeoutSec, dbHost: s.pgBouncer ? 'pgbouncer' : 'postgres', paymentBaseUrl: `http://payments-${s.paymentProvider}.example`, paymentFlow: s.paymentFlow, paymentGuard: s.paymentGuard, paymentIdempotency: s.paymentIdempotency, cache: s.cache, admissionRps: s.admissionRps, replicas: s.replicas };
}

async function writeConfig(s: SystemState): Promise<void> {
  await kube.call('PATCH', `/api/v1/namespaces/${WG}/configmaps/shop-api-config`, { data: { 'config.json': JSON.stringify(shopConfig(s)) } }, 'application/merge-patch+json');
}

/** One patch: image (release), replicas, memory limit. A new pod template makes Kubernetes roll the pods one at a time. */
async function deployShop(s: SystemState): Promise<void> {
  const version = RELEASE_VERSIONS[s.release];
  await kube.patchDeployment(WG, 'shop-api', {
    spec: {
      replicas: s.replicas,
      template: {
        metadata: { labels: { version } },
        spec: { containers: [{ name: 'shop-api', image: `registry.wintergear.example/shop-api:${version}`, resources: { limits: { memory: `${s.memoryMiB}Mi`, cpu: '1' }, requests: { memory: '128Mi', cpu: '100m' } } }] },
      },
    },
  });
}

async function setTraffic(multiplier: number): Promise<void> {
  const d = await kube.getDeployment(LAB, 'k6');
  const cur = d.spec.template.spec.containers[0].env?.find((e: any) => e.name === 'TRAFFIC_MULTIPLIER')?.value;
  if (cur === String(multiplier) && (d.spec.replicas ?? 0) > 0) return;
  await kube.patchDeployment(LAB, 'k6', { spec: { replicas: 1, template: { spec: { containers: [{ name: 'k6', env: [{ name: 'TRAFFIC_MULTIPLIER', value: String(multiplier) }] }] } } } });
}

async function setProviders(sc: Scenario): Promise<void> {
  for (const id of ['primary', 'secondary'] as const) {
    const body = JSON.stringify(sc.providers[id]);
    const res = await fetch(`http://payments-${id}.${LAB}.svc.cluster.local/chaos`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`payments-${id} /chaos -> HTTP ${res.status}`);
  }
}

async function applyScenario(sc: Scenario): Promise<void> {
  await track(async () => {
    scenario = sc;
    await setProviders(sc);
    await setTraffic(sc.trafficMultiplier);
  });
}

async function waitSettled(ns: string, name: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await kube.deploymentSettled(ns, name)) return;
    if (Date.now() > deadline) throw new Error(`${ns}/${name} did not settle in ${Math.round(timeoutMs / 1000)} s`);
    await sleep(2000);
  }
}

// ------------------------------------------------------------------------------------------------ database
async function adminClient(database: string): Promise<DbClient> {
  const c = new Client({ host: PG_HOST, user: 'shop', password: 'shop', database, connectionTimeoutMillis: 5000 });
  await c.connect();
  return c;
}

async function waitForPostgres(): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      (await adminClient('postgres')).end().catch(() => {});
      return;
    } catch {
      await sleep(2000);
    }
  }
  throw new Error('postgres is not reachable');
}

/** Build the template database once; every run starts from a copy of it (seconds instead of minutes). */
async function ensureSeed(): Promise<void> {
  await waitForPostgres();
  const admin = await adminClient('postgres');
  try {
    const label = `seed ${SEED_RESERVATIONS} v2`;
    const row = (await admin.query("SELECT shobj_description(oid, 'pg_database') AS label FROM pg_database WHERE datname = 'shop_seed'")).rows[0];
    if (row?.label === label) return;
    if (row) await admin.query('DROP DATABASE shop_seed'); // built with other settings
    console.log(`seeding shop_seed (${SEED_RESERVATIONS} reservations) ...`);
    await admin.query('CREATE DATABASE shop_seed');
  } finally {
    await admin.end();
  }
  const seed = await adminClient('shop_seed');
  try {
    await seed.query(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8').replace(':reservations', String(SEED_RESERVATIONS)));
  } catch (e) {
    await seed.end();
    const cleanup = await adminClient('postgres'); // never leave a half-built template behind
    await cleanup.query('DROP DATABASE IF EXISTS shop_seed');
    await cleanup.end();
    throw e;
  }
  await seed.end();
  const mark = await adminClient('postgres');
  await mark.query(`COMMENT ON DATABASE shop_seed IS '${`seed ${SEED_RESERVATIONS} v2`}'`);
  await mark.end();
  console.log('seeded');
}

/** Postgres is ready when its StatefulSet has rolled out and it accepts connections. */
async function waitPostgresReady(timeoutMs = 240000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  await sleep(2000);
  for (;;) {
    try {
      const sts = await kube.call('GET', `/apis/apps/v1/namespaces/${WG}/statefulsets/postgres`);
      const ok = (sts.status.observedGeneration ?? 0) >= sts.metadata.generation && (sts.status.readyReplicas ?? 0) === 1 && sts.status.currentRevision === sts.status.updateRevision;
      if (ok) {
        (await adminClient('postgres')).end().catch(() => {});
        return;
      }
    } catch {
      /* restarting */
    }
    if (Date.now() > deadline) throw new Error('postgres did not come back');
    await sleep(2000);
  }
}

async function postgresSettled(): Promise<boolean> {
  const sts = await kube.call('GET', `/apis/apps/v1/namespaces/${WG}/statefulsets/postgres`);
  return (sts.status.observedGeneration ?? 0) >= sts.metadata.generation && (sts.status.readyReplicas ?? 0) === 1 && sts.status.currentRevision === sts.status.updateRevision;
}

/** max_connections and the database size are real Postgres settings: a restart, with a blip every client sees. */
async function configureDatabase(maxConnections: number, size: 'standard' | 'large'): Promise<void> {
  const admin = await adminClient('postgres');
  let current = 0;
  try {
    current = Number((await admin.query('SHOW max_connections')).rows[0].max_connections);
    if (current !== maxConnections) await admin.query(`ALTER SYSTEM SET max_connections = ${Math.round(maxConnections)}`);
  } finally {
    await admin.end();
  }
  const sts = await kube.call('GET', `/apis/apps/v1/namespaces/${WG}/statefulsets/postgres`);
  const res = sts.spec.template.spec.containers[0].resources?.limits ?? {};
  const want = DB_SIZES[size];
  if (res.cpu !== want.cpu || res.memory !== want.memory) {
    await kube.call('PATCH', `/apis/apps/v1/namespaces/${WG}/statefulsets/postgres`, { spec: { template: { spec: { containers: [{ name: 'postgres', resources: { limits: want, requests: { cpu: '500m', memory: '256Mi' } } }] } } } }, 'application/strategic-merge-patch+json');
  } else if (current !== maxConnections) {
    await kube.call('DELETE', `/api/v1/namespaces/${WG}/pods/postgres-0`);
  } else return;
  await waitPostgresReady();
}

async function setIndex(present: boolean): Promise<void> {
  const db = await adminClient('shop');
  try {
    if (present) {
      await db.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME} ON reservations (sku, status)`);
      await db.query('ANALYZE reservations');
    } else await db.query(`DROP INDEX CONCURRENTLY IF EXISTS ${INDEX_NAME}`);
  } finally {
    await db.end();
  }
}

async function setStatefulSet(name: string, replicas: 0 | 1): Promise<void> {
  await kube.call('PATCH', `/apis/apps/v1/namespaces/${WG}/statefulsets/${name}`, { spec: { replicas } }, 'application/merge-patch+json');
  const deadline = Date.now() + 120000;
  for (;;) {
    const sts = await kube.call('GET', `/apis/apps/v1/namespaces/${WG}/statefulsets/${name}`);
    if (replicas === 0 ? (sts.status.replicas ?? 0) === 0 : (sts.status.readyReplicas ?? 0) === 1) return;
    if (Date.now() > deadline) throw new Error(`${name} did not become ${replicas === 0 ? 'absent' : 'ready'}`);
    await sleep(2000);
  }
}
const setPooler = (replicas: 0 | 1) => setStatefulSet('pgbouncer', replicas);
const setCache = (on: boolean) => setStatefulSet('redis', on ? 1 : 0);

// The rolling restart is a CronJob in wintergear. Cron can express intervals that divide the hour, or whole hours that divide the day.
const CRON_EVERY = [1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720, 1440];
const cronEvery = (min: number) => CRON_EVERY.reduce((best, v) => (Math.abs(v - min) < Math.abs(best - min) ? v : best));
function cronSchedule(every: number, now: Date): string {
  if (every < 60) return `${now.getUTCMinutes() % every}-59/${every} * * * *`;
  const h = every / 60;
  return `${now.getUTCMinutes()} ${now.getUTCHours() % h}-23/${h} * * *`;
}
const CRON_PATH = `/apis/batch/v1/namespaces/${WG}/cronjobs`;
async function setRestartSchedule(everyMin: number | null): Promise<void> {
  await kube.call('DELETE', `${CRON_PATH}/shop-api-restart?propagationPolicy=Background`).catch((e) => {
    if ((e as { status?: number }).status !== 404) throw e;
  });
  if (everyMin === null) return;
  await kube.call('POST', CRON_PATH, {
    apiVersion: 'batch/v1',
    kind: 'CronJob',
    metadata: { name: 'shop-api-restart', namespace: WG },
    spec: {
      schedule: cronSchedule(cronEvery(everyMin), new Date()),
      timeZone: 'Etc/UTC',
      concurrencyPolicy: 'Forbid',
      successfulJobsHistoryLimit: 1,
      failedJobsHistoryLimit: 1,
      jobTemplate: {
        spec: {
          backoffLimit: 0,
          ttlSecondsAfterFinished: 300,
          template: {
            metadata: { labels: { app: 'shop-api-restart' } },
            spec: {
              serviceAccountName: 'shop-api-restart',
              restartPolicy: 'Never',
              initContainers: [{ name: 'restart', image: KUBECTL_IMAGE, args: ['rollout', 'restart', 'deployment/shop-api', '-n', WG] }],
              containers: [{ name: 'record', image: KUBECTL_IMAGE, args: ['create', '-f', '/event/event.yaml'], volumeMounts: [{ name: 'event', mountPath: '/event' }] }],
              volumes: [{ name: 'event', configMap: { name: 'shop-api-restart-event' } }],
            },
          },
        },
      },
    },
  });
}

async function setStatementTimeout(sec: number): Promise<void> {
  const admin = await adminClient('postgres');
  try {
    await admin.query(`ALTER DATABASE shop SET statement_timeout = '${Math.round(sec * 1000)}ms'`);
  } finally {
    await admin.end();
  }
}

async function resetDatabase(): Promise<void> {
  const admin = await adminClient('postgres');
  try {
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'shop' AND pid <> pg_backend_pid()");
    await admin.query('DROP DATABASE IF EXISTS shop');
    await admin.query('CREATE DATABASE shop TEMPLATE shop_seed');
  } finally {
    await admin.end();
  }
}

// ------------------------------------------------------------------------------------------------ run flow
async function setRunId(id: string): Promise<void> {
  await kube.patchDeployment(LAB, 'otel-agent', { spec: { template: { spec: { containers: [{ name: 'otel-agent', env: [{ name: 'LAB_RUN_ID', value: id }] }] } } } });
  await sleep(1500);
  await waitSettled(LAB, 'otel-agent', 120000);
}

async function startRun(r: Run, start: SystemState, sc: Scenario, warmupMs: number): Promise<void> {
  const alive = () => run === r;
  try {
    await seeded;
    // 1. stop the old run's traffic and pods first, so their events belong to the old run
    await track(async () => {
      await kube.scaleDeployment(LAB, 'k6', 0);
      await kube.scaleDeployment(WG, 'shop-api', 0);
      await waitSettled(WG, 'shop-api', 120000);
    });
    if (!alive()) return;
    // 2. from now on everything the cluster collector sees carries the new run id
    await track(() => setRunId(r.id));
    if (!alive()) return;
    // 3. fresh database, the previous release at baseline
    await track(async () => {
      const prev = previousState(start);
      await configureDatabase(prev.postgresMaxConnections, prev.dbSize);
      await resetDatabase();
      await setStatementTimeout(prev.sqlTimeoutSec);
      if (prev.indexPresent) await setIndex(true);
      if (prev.pgBouncer) await setPooler(1);
      else await setPooler(0);
      await setCache(prev.cache === 'naive-5min'); // a new pod is a cold cache
      await setRestartSchedule(prev.restartEveryMin);
      clientBackoff = prev.clientBackoff;
      await writeConfig(prev);
      state = prev;
      await deployShop(prev);
      await waitSettled(WG, 'shop-api', 180000);
    });
    for (const id of ['primary', 'secondary']) await fetch(`http://payments-${id}.${LAB}.svc.cluster.local/ledger`, { method: 'DELETE', signal: AbortSignal.timeout(5000) }).catch(() => {});
    await applyScenario(presetScenario('baseline')!);
    if (!alive()) return;
    // 4. warm-up on the previous release, then the starting state is rolled out
    r.phase = 'warming';
    r.warmupEndsAt = Date.now() + warmupMs;
    while (alive() && Date.now() < r.warmupEndsAt) await sleep(Math.min(1000, r.warmupEndsAt - Date.now()));
    if (!alive()) return;
    await applyState(start);
    await applyScenario(sc);
    r.phase = 'running';
  } catch (e) {
    console.error('run failed:', e);
    if (alive()) {
      r.phase = 'failed';
      r.error = (e as Error).message;
    }
  }
}

function planTransitions(prev: SystemState, next: SystemState): Transition[] {
  const out: Transition[] = [];
  const changed = (...fs: (keyof SystemState)[]) => fs.filter((f) => prev[f] !== next[f]) as string[];
  const deploy = changed('release', 'memoryMiB', 'memoryLeak');
  if (deploy.length) out.push({ kind: 'rolling-deploy', fields: deploy, description: `new ReplicaSet; ${next.replicas} pods replaced one at a time`, durationSec: next.replicas * 30 });
  const scale = changed('replicas');
  if (scale.length) out.push({ kind: 'scale', fields: scale, description: `scale from ${prev.replicas} to ${next.replicas} pods`, durationSec: 20 });
  const db = changed('postgresMaxConnections', 'dbSize');
  if (db.length) out.push({ kind: 'database-restart', fields: db, description: 'Postgres restarts with the new setting; clients see a short outage', durationSec: 30 });
  const index = changed('indexPresent');
  if (index.length) out.push({ kind: 'index-build', fields: index, description: next.indexPresent ? 'CREATE INDEX CONCURRENTLY on reservations(sku, status)' : 'DROP INDEX CONCURRENTLY', durationSec: next.indexPresent ? 90 : 5 });
  const pooler = changed('pgBouncer');
  if (pooler.length) out.push({ kind: next.pgBouncer ? 'pooler-start' : 'pooler-stop', fields: pooler, description: next.pgBouncer ? 'PgBouncer starts; shop-api switches to it when it is ready' : 'shop-api switches back to Postgres; PgBouncer is removed', durationSec: 60 });
  const side = changed('cache');
  if (side.length) out.push({ kind: 'sidecar', fields: side, description: next.cache === 'none' ? 'shop-api stops using Redis, then it is removed' : 'Redis starts; shop-api uses it when its configuration reaches the pods; the cache starts cold', durationSec: 60 });
  const config = changed('poolPerReplica', 'sqlTimeoutSec', 'paymentProvider', 'paymentFlow', 'paymentGuard', 'paymentIdempotency', 'admissionRps', 'clientBackoff');
  if (config.length) out.push({ kind: 'config-rollout', fields: config, description: 'ConfigMap changed; mounted files reach pods on the kubelet sync period', durationSec: 60 });
  if (prev.restartEveryMin !== next.restartEveryMin) {
    const every = next.restartEveryMin === null ? null : cronEvery(next.restartEveryMin);
    out.push({ kind: 'restart-schedule', fields: ['restartEveryMin'], description: every === null ? 'CronJob shop-api-restart deleted' : `CronJob shop-api-restart runs every ${every} min${every === next.restartEveryMin ? '' : ` (the closest interval a cron schedule can express to ${next.restartEveryMin})`}`, durationSec: 0 });
  }
  return out;
}

/** Apply a validated state. Throws a KubeError-free Error on failure. */
async function applyState(next: SystemState): Promise<Transition[]> {
  return track(async () => {
    const prev = state ?? next;
    const t = planTransitions(prev, next);
    const poolerOp = t.find((x) => x.kind === 'pooler-start' || x.kind === 'pooler-stop');
    const cacheOp = t.find((x) => x.kind === 'sidecar');
    // the limit is shared by the pods, so a change of replica count changes each pod's share: it goes into the configuration too
    const configChange = t.some((x) => x.kind === 'config-rollout') || (next.admissionRps !== null && prev.replicas !== next.replicas);
    if (configChange) await writeConfig({ ...next, pgBouncer: poolerOp ? prev.pgBouncer : next.pgBouncer, cache: cacheOp ? prev.cache : next.cache });
    clientBackoff = next.clientBackoff;
    if (prev.restartEveryMin !== next.restartEveryMin) await setRestartSchedule(next.restartEveryMin);
    if (prev.sqlTimeoutSec !== next.sqlTimeoutSec) await setStatementTimeout(next.sqlTimeoutSec);
    if (t.some((x) => x.kind === 'rolling-deploy' || x.kind === 'scale') || !state) await deployShop(next);
    // slow, real operations run in the background; `settled` stays false until they are over
    if (t.some((x) => x.kind === 'database-restart' || x.kind === 'index-build' || x.kind === 'pooler-start' || x.kind === 'pooler-stop' || x.kind === 'sidecar')) {
      void track(async () => {
        try {
          if (t.some((x) => x.kind === 'database-restart')) await configureDatabase(next.postgresMaxConnections, next.dbSize);
          if (t.some((x) => x.kind === 'index-build')) await setIndex(next.indexPresent);
          // what starts is started first, then shop-api is pointed at it; what stops is left out of the configuration first, and removed once every pod has it
          if (cacheOp && next.cache !== 'none') await setCache(true);
          if (poolerOp?.kind === 'pooler-start') await setPooler(1);
          if (cacheOp || poolerOp) await writeConfig(next);
          if (cacheOp && next.cache === 'none') {
            await sleep(75000);
            await setCache(false);
          }
          if (poolerOp?.kind === 'pooler-stop') {
            await sleep(75000);
            await setPooler(0);
          }
        } catch (e) {
          console.error('background operation failed:', e);
          if (run) run.error = (e as Error).message;
        }
      });
    }
    state = next;
    transitions = t;
    lastApplyAt = Date.now();
    return t;
  });
}

// ------------------------------------------------------------------------------------------------ status
async function status() {
  const pods = await kube.listPods(WG, 'app=shop-api');
  const settledNow = run?.phase === 'running' && working === 0 && (await Promise.all([kube.deploymentSettled(WG, 'shop-api'), kube.deploymentSettled(LAB, 'otel-agent'), postgresSettled()])).every(Boolean);
  const maxSec = Math.max(0, ...transitions.map((t) => t.durationSec));
  return {
    runId: run?.id ?? null,
    time: new Date().toISOString(),
    phase: run?.phase ?? null,
    warmupEndsAt: run?.warmupEndsAt ? new Date(run.warmupEndsAt).toISOString() : null,
    error: run?.error ?? null,
    state,
    scenario,
    transitions,
    settled: settledNow,
    appliedAt: lastApplyAt ? new Date(lastApplyAt).toISOString() : null,
    settledAt: transitions.length ? new Date(lastApplyAt + maxSec * 1000).toISOString() : null,
    running: true,
    runtime: {
      pods: pods.items.map((p: any) => ({
        name: p.metadata.name,
        version: p.metadata.labels?.version,
        phase: p.status.phase,
        ready: (p.status.containerStatuses?.[0]?.ready ?? false) === true,
        restarts: p.status.containerStatuses?.[0]?.restartCount ?? 0,
        lastTerminated: p.status.containerStatuses?.[0]?.lastState?.terminated?.reason ?? null,
      })),
    },
  };
}

// ------------------------------------------------------------------------------------------------ HTTP
const ALLOWED_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (d) => {
      raw += d;
      if (raw.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const MAX_BACKFILL_MIN = 25;

createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('access-control-allow-methods', 'GET, PUT, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  try {
    if (req.method === 'GET' && path === '/health') return send(res, 200, { status: 'ok', runId: run?.id ?? null });
    // how the customers' clients behave when a request fails; the load generator reads this every few seconds
    if (req.method === 'GET' && path === '/client-config') return send(res, 200, { clientBackoff });
    if (req.method === 'GET' && path === '/state') {
      if (!run) return send(res, 404, { error: 'no run is active; POST /run first' });
      return send(res, 200, await status());
    }
    if (req.method === 'POST' && path === '/run') {
      const body = (await readBody(req)) as Record<string, unknown>;
      const errors: string[] = [];
      let start: SystemState | null = null;
      const stateIn = body.state;
      if (stateIn !== undefined) {
        const v = validateState(stateIn);
        if (v.ok) start = v.value;
        else errors.push(...v.errors.map((e) => `state: ${e}`));
      }
      let sc = presetScenario('incident-1')!;
      if (typeof body.scenario === 'string') {
        const s = presetScenario(body.scenario);
        if (s) sc = s;
        else errors.push(`scenario: unknown preset "${body.scenario}"`);
      } else if (body.scenario !== undefined) {
        const v = validateScenario(body.scenario);
        if (v.ok) sc = v.value;
        else errors.push(...v.errors.map((e) => `scenario: ${e}`));
      }
      const bf = body.backfillMinutes ?? 20;
      if (typeof bf !== 'number' || !(bf >= 0 && bf <= MAX_BACKFILL_MIN)) errors.push(`backfillMinutes must be a number between 0 and ${MAX_BACKFILL_MIN}`);
      if (body.seed !== undefined && typeof body.seed !== 'number' && typeof body.seed !== 'string') errors.push('seed must be a number or a string');
      const wm = body.warmupMinutes ?? WARMUP_MINUTES;
      if (typeof wm !== 'number' || !(wm >= 0 && wm <= 60)) errors.push('warmupMinutes must be a number between 0 and 60');
      if (errors.length) return send(res, 400, { errors });
      if (!start) start = { ...INITIAL_STATE };
      const now = Date.now();
      const r: Run = { id: typeof body.runId === 'string' ? body.runId : newRunId(now), token: ++counter, phase: 'resetting', startedAt: now, warmupEndsAt: null, error: null };
      run = r;
      transitions = [];
      void startRun(r, start, sc, (wm as number) * 60_000);
      return send(res, 200, { runId: r.id, seed: body.seed ?? now, state: start, scenario: sc, backfillMinutes: bf, warmupMinutes: wm, startedAt: new Date(now).toISOString(), transitions: [] });
    }
    if (req.method === 'POST' && path === '/stop') {
      run = null;
      await kube.scaleDeployment(LAB, 'k6', 0).catch(() => {});
      return send(res, 200, { status: 'stopped' });
    }
    if (req.method === 'PUT' && path === '/state') {
      if (!run) return send(res, 409, { error: 'no run is active; POST /run first' });
      const v = validateState(await readBody(req));
      if (!v.ok) return send(res, 400, { errors: v.errors });
      if (run.phase !== 'running') return send(res, 409, { error: `the run is ${run.phase}; the cluster is not ready for a change yet` });
      const unsupported = STATE_FIELDS.filter((f) => !SUPPORTED.has(f) && state && state[f] !== v.value[f]);
      if (unsupported.length) return send(res, 501, { errors: [`the real backend cannot change ${unsupported.join(', ')} yet`] });
      return send(res, 200, { runId: run.id, transitions: await applyState(v.value) });
    }
    if (req.method === 'PUT' && path === '/scenario') {
      if (!run) return send(res, 409, { error: 'no run is active; POST /run first' });
      const v = validateScenario(await readBody(req));
      if (!v.ok) return send(res, 400, { errors: v.errors });
      await applyScenario(v.value);
      return send(res, 200, { scenario: v.value });
    }
    const preset = path.match(/^\/scenario\/preset\/([^/]+)$/);
    if (req.method === 'POST' && preset) {
      if (!run) return send(res, 409, { error: 'no run is active; POST /run first' });
      const s = presetScenario(decodeURIComponent(preset[1]!));
      if (!s) return send(res, 404, { error: `unknown preset; choose one of ${PRESET_NAMES.join(', ')}` });
      await applyScenario(s);
      return send(res, 200, { scenario: s });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    return send(res, 400, { error: (e as Error).message });
  }
}).listen(PORT, '0.0.0.0', () => console.log(`lab-operator listening on :${PORT}`));

// ------------------------------------------------------------------------------------------------ reconciliation
// Payments that need manual reconciliation: charges at a provider without a paid order (the order failed after the charge), plus
// every extra charge of the same checkout (a retry that was not idempotent). The providers keep the ledger; the orders are in the
// database. The number is a gauge of the shop's deployment, sent like any other metric of the shop.
async function reconciliationPending(): Promise<number> {
  const charges = new Map<string, number>();
  for (const id of ['primary', 'secondary']) {
    const res = await fetch(`http://payments-${id}.${LAB}.svc.cluster.local/ledger`, { signal: AbortSignal.timeout(5000) });
    for (const [checkout, n] of Object.entries((await res.json()) as Record<string, number>)) charges.set(checkout, (charges.get(checkout) ?? 0) + n);
  }
  const db = await adminClient('shop');
  let paid: Set<string>;
  try {
    paid = new Set((await db.query("SELECT checkout_id FROM orders WHERE status = 'paid'")).rows.map((r: { checkout_id: string }) => r.checkout_id));
  } finally {
    await db.end();
  }
  let pending = 0;
  for (const [checkout, n] of charges) pending += (n - 1) + (paid.has(checkout) ? 0 : 1);
  return pending;
}

async function pushReconciliation(): Promise<void> {
  if (run?.phase !== 'running') return;
  const value = await reconciliationPending();
  const now = String(BigInt(Date.now()) * 1_000_000n);
  const attr = (key: string, v: string) => ({ key, value: { stringValue: v } });
  const body = {
    resourceMetrics: [{
      resource: { attributes: [attr('service.name', 'shop-api'), attr('service.instance.id', 'shop-api-deployment'), attr('service.namespace', 'wintergear'), attr('deployment.environment.name', 'production'), attr('cloud.region', 'eu-west-1')] },
      scopeMetrics: [{ scope: { name: 'shop' }, metrics: [{ name: 'shop.payment.reconciliation.pending', unit: '{payment}', gauge: { dataPoints: [{ timeUnixNano: now, asInt: String(value) }] } }] }],
    }],
  };
  await fetch(`http://otel-agent.${LAB}.svc.cluster.local:4318/v1/metrics`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
}
setInterval(() => void pushReconciliation().catch(() => {}), 10000).unref();

const seeded = ensureSeed();
seeded.catch((e) => console.error('seeding failed:', e));
