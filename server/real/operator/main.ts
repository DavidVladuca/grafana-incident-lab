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
const SEED_RESERVATIONS = Number(process.env.SEED_RESERVATIONS ?? 250000);
const PG_HOST = process.env.PGHOST ?? `postgres.${WG}.svc.cluster.local`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fields the operator can apply to the running cluster so far. Everything else must equal what is deployed. */
const SUPPORTED = new Set<string>(['release', 'memoryLeak', 'replicas', 'memoryMiB', 'poolPerReplica', 'sqlTimeoutSec', 'paymentProvider']);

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
  return { poolPerReplica: s.poolPerReplica, sqlTimeoutSec: s.sqlTimeoutSec, dbHost: 'postgres', paymentBaseUrl: `http://payments-${s.paymentProvider}.example` };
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
    const label = `seed ${SEED_RESERVATIONS}`;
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
  await mark.query(`COMMENT ON DATABASE shop_seed IS '${`seed ${SEED_RESERVATIONS}`}'`);
  await mark.end();
  console.log('seeded');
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
      await resetDatabase();
      const prev = previousState(start);
      await writeConfig(prev);
      state = prev;
      await deployShop(prev);
      await waitSettled(WG, 'shop-api', 180000);
    });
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
  const config = changed('poolPerReplica', 'sqlTimeoutSec', 'paymentProvider');
  if (config.length) out.push({ kind: 'config-rollout', fields: config, description: 'ConfigMap changed; mounted files reach pods on the kubelet sync period', durationSec: 60 });
  return out;
}

/** Apply a validated state. Throws a KubeError-free Error on failure. */
async function applyState(next: SystemState): Promise<Transition[]> {
  return track(async () => {
    const prev = state ?? next;
    const t = planTransitions(prev, next);
    if (t.some((x) => x.kind === 'config-rollout')) await writeConfig(next);
    if (t.some((x) => x.kind !== 'config-rollout') || !state) await deployShop(next);
    state = next;
    transitions = t;
    lastApplyAt = Date.now();
    return t;
  });
}

// ------------------------------------------------------------------------------------------------ status
async function status() {
  const pods = await kube.listPods(WG, 'app=shop-api');
  const settledNow = run?.phase === 'running' && working === 0 && (await Promise.all([kube.deploymentSettled(WG, 'shop-api'), kube.deploymentSettled(LAB, 'otel-agent')])).every(Boolean);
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

const seeded = ensureSeed();
seeded.catch((e) => console.error('seeding failed:', e));
