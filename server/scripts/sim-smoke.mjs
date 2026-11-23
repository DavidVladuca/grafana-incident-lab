// End-to-end check of the telemetry generator against the running stack (npm run obs:up, then npm run sim:up or sim:dev).
//   1. POST /run with a fixed seed, the incident-1 starting state and 5 minutes of backfill
//   2. check Prometheus, Loki and Tempo for what that state implies
//   3. PUT /state with the "rollback" state, wait for the rollout, check that service_version changed on every pod
// Zero dependencies. Exit code 1 if any check fails.
import { INITIAL_STATE } from '../../src/sim/contract.ts';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const h = '127.0.0.1';
const sim = `http://${h}:${env.SIM_PORT}`;
const prom = `http://${h}:${env.PROMETHEUS_PORT}`;
const loki = `http://${h}:${env.LOKI_PORT}`;
const tempo = `http://${h}:${env.TEMPO_PORT}`;
const timeoutMs = Number(process.env.SMOKE_TIMEOUT ?? 90) * 1000;

// The states are given here as plain values (the generator never reads design node IDs; the contract test
// pins INITIAL_STATE to n-root and ROLLBACK to n-A).
const START = INITIAL_STATE;
const ROLLBACK = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false };

const runId = `smoke-sim-${Date.now()}`;
const results = [];
const record = (name, ok, detail = '') => results.push({ name, ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), ...init });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${url.split('?')[0]}: ${(await r.text()).slice(0, 160)}`);
  return r.json();
}
async function poll(fn, ms = timeoutMs) {
  const deadline = Date.now() + ms;
  let last = { ok: false, detail: 'timeout' };
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last.ok) return last;
    } catch (e) {
      last = { ok: false, detail: e.message };
    }
    await sleep(2000);
  }
  return last;
}
const q = (query) => getJson(`${prom}/api/v1/query?${new URLSearchParams({ query })}`).then((j) => j.data.result);

// ---- 1. start a run
let start;
try {
  start = await getJson(`${sim}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seed: 20261123, runId, state: START, scenario: 'incident-1', backfillMinutes: 5 }) });
  record('POST /run starts a run with backfill', start.runId === runId && start.backfillMinutes === 5, `run ${runId}`);
} catch (e) {
  record('POST /run starts a run with backfill', false, e.message);
}

if (start) {
  const startedAtMs = Date.parse(start.startedAt);
  // Wait for two real ticks after the backfill.
  await sleep(12_000);

  // ---- 2a. metrics: everything the state implies, with the right labels
  const expectShop = [
    'http_server_request_duration_seconds_bucket', 'http_server_active_requests', 'v8js_memory_heap_used_bytes', 'v8js_memory_heap_limit_bytes',
    'v8js_gc_duration_seconds_bucket', 'nodejs_eventloop_delay_p99_seconds', 'db_client_connection_count', 'db_client_connection_max',
    'db_client_connection_pending_requests', 'db_client_connection_wait_time_seconds_bucket', 'db_client_operation_duration_seconds_bucket',
    'shop_db_queries_per_request_bucket', 'http_client_request_duration_seconds_bucket', 'shop_payment_attempts_total', 'shop_orders_placed_total',
    'container_memory_working_set_bytes', 'k8s_container_memory_limit_bytes', 'container_cpu_usage', 'k8s_container_restarts',
    'k8s_deployment_desired', 'k8s_deployment_available', 'shop_payment_reconciliation_pending',
  ];
  const expectPg = [
    'postgresql_backends', 'postgresql_connection_max', 'postgresql_activity_count', 'postgresql_lock_waits', 'postgresql_sequential_scans_total',
    'postgresql_index_scans_total', 'postgresql_rows_scanned_total', 'postgresql_operations_total', 'postgresql_commits_total', 'system_cpu_utilization_ratio',
  ];
  const m = await poll(async () => {
    const rows = await q(`count by (__name__, job) ({lab_run_id="${runId}"})`);
    const have = new Set(rows.map((r) => `${r.metric.job}|${r.metric.__name__}`));
    const missing = [...expectShop.map((n) => `wintergear/shop-api|${n}`), ...expectPg.map((n) => `wintergear/postgres|${n}`)].filter((x) => !have.has(x));
    return { ok: !missing.length, detail: missing.length ? `missing: ${missing.map((x) => x.split('|')[1]).join(', ')}` : `${expectShop.length + expectPg.length} metrics present` };
  });
  record('Prometheus has every catalogue metric the state implies', m.ok, m.detail);

  const lab = await poll(async () => {
    const r = (await q(`http_server_request_duration_seconds_count{lab_run_id="${runId}",http_route="/api/checkout"}`))[0]?.metric;
    if (!r) return { ok: false, detail: 'no checkout series yet' };
    const want = { job: 'wintergear/shop-api', service_namespace: 'wintergear', deployment_environment_name: 'production', cloud_region: 'eu-west-1', lab_run_id: runId, http_request_method: 'POST', http_response_status_code: '201' };
    const bad = Object.entries(want).filter(([k, v]) => r[k] !== v && !(k === 'http_response_status_code'));
    const extra = ['instance', 'service_version'].filter((k) => !r[k]);
    return { ok: !bad.length && !extra.length, detail: bad.length || extra.length ? `wrong or missing labels: ${[...bad.map(([k]) => k), ...extra].join(', ')}` : 'promoted labels and request labels present' };
  });
  record('metric labels follow the conventions', lab.ok, lab.detail);

  // ---- 2b. backfill: data exists from the backfilled range
  const bf = await poll(async () => {
    const end = Math.floor(Date.now() / 1000);
    const j = await getJson(`${prom}/api/v1/query_range?${new URLSearchParams({ query: `v8js_memory_heap_used_bytes{lab_run_id="${runId}"}`, start: String(Math.floor(startedAtMs / 1000)), end: String(end), step: '15' })}`);
    const first = Math.min(...j.data.result.flatMap((s) => s.values.map((v) => v[0])));
    const ageMin = (end - first) / 60;
    return { ok: Number.isFinite(first) && ageMin > 4.5, detail: Number.isFinite(first) ? `history reaches back ${ageMin.toFixed(1)} min` : 'no samples' };
  });
  record('Prometheus has data from the backfilled range', bf.ok, bf.detail);

  // ---- 2c. exemplar -> trace
  const ex = await poll(async () => {
    const now = Math.floor(Date.now() / 1000);
    const j = await getJson(`${prom}/api/v1/query_exemplars?${new URLSearchParams({ query: `http_server_request_duration_seconds_bucket{lab_run_id="${runId}"}`, start: String(now - 600), end: String(now) })}`);
    const e = j.data.flatMap((s) => s.exemplars)[0];
    if (!e) return { ok: false, detail: 'no exemplar yet' };
    const t = await getJson(`${tempo}/api/traces/${e.labels.trace_id}`);
    const found = JSON.stringify(t).includes('http.route');
    return { ok: found, detail: found ? `exemplar trace ${e.labels.trace_id} resolves in Tempo` : 'trace not found in Tempo' };
  });
  record('an exemplar on http_server_request_duration_seconds links to a real trace', ex.ok, ex.detail);

  // ---- 2d. Loki: request log with a trace ID that resolves; a deploy event
  const lg = await poll(async () => {
    const now = BigInt(Date.now()) * 1_000_000n;
    const params = new URLSearchParams({ query: `{service_name="shop-api"} | lab_run_id="${runId}" |= "POST /api/checkout"`, start: String(now - 1_200_000_000_000n), end: String(now), limit: '5' });
    const j = await getJson(`${loki}/loki/api/v1/query_range?${params}`);
    const stream = j.data.result[0]?.stream;
    if (!stream?.trace_id) return { ok: false, detail: 'no request log with a trace ID yet' };
    const t = await getJson(`${tempo}/api/traces/${stream.trace_id}`);
    const ok = JSON.stringify(t).includes('POST /api/checkout');
    return { ok, detail: ok ? `log trace ${stream.trace_id} resolves in Tempo` : 'trace of the log line not found in Tempo' };
  });
  record('Loki has a shop-api request log whose trace ID resolves in Tempo', lg.ok, lg.detail);

  const ev = await poll(async () => {
    const now = BigInt(Date.now()) * 1_000_000n;
    const params = new URLSearchParams({ query: `{service_name="k8s-events"} | lab_run_id="${runId}" |= "Scaled up replica set"`, start: String(now - 1_200_000_000_000n), end: String(now), limit: '5' });
    const j = await getJson(`${loki}/loki/api/v1/query_range?${params}`);
    const line = j.data.result[0]?.values[0]?.[1];
    return { ok: !!line, detail: line ?? 'no deploy event yet' };
  });
  record('Loki has the k8s-events deploy log', ev.ok, ev.detail);

  // ---- 2e. Tempo: a checkout trace with the expected span order
  const tr = await poll(async () => {
    const now = Math.floor(Date.now() / 1000);
    const query = `{ resource.service.name = "shop-api" && resource.lab.run_id = "${runId}" && name = "POST /api/checkout" && status != error }`;
    const found = await getJson(`${tempo}/api/search?${new URLSearchParams({ q: query, limit: '20', start: String(now - 900), end: String(now) })}`);
    const want = ['pool.acquire', 'BEGIN', 'UPDATE inventory', 'POST', 'COMMIT'];
    for (const t of found.traces ?? []) {
      const j = await getJson(`${tempo}/api/traces/${t.traceID}`);
      const spans = j.batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans)).sort((a, b) => (BigInt(a.startTimeUnixNano) < BigInt(b.startTimeUnixNano) ? -1 : 1));
      const names = spans.map((s) => s.name).filter((n) => want.includes(n));
      if (JSON.stringify(names) === JSON.stringify(want)) return { ok: true, detail: `trace ${t.traceID}: ${names.join(' > ')}` };
    }
    return { ok: false, detail: `${found.traces?.length ?? 0} checkout traces, none with ${want.join(' > ')}` };
  });
  record('Tempo has a POST /api/checkout trace with pool.acquire, BEGIN, UPDATE inventory, payment and COMMIT in order', tr.ok, tr.detail);

  // ---- 3. apply a new state, wait for the rollout, service_version changes on every pod
  try {
    const put = await getJson(`${sim}/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ROLLBACK) });
    record('PUT /state accepts the new state and plans a rolling deploy', put.transitions.some((t) => t.kind === 'rolling-deploy'), put.transitions.map((t) => t.kind).join(', '));
    const roll = await poll(async () => {
      const st = await getJson(`${sim}/state`);
      const pods = st.runtime.pods.filter((p) => p.phase !== 'terminating');
      const done = pods.length === ROLLBACK.replicas && pods.every((p) => p.version === '2026.11.3' && p.phase === 'ready');
      return { ok: done, detail: done ? `${pods.length} pods on 2026.11.3` : pods.map((p) => `${p.version}/${p.phase}`).join(' ') };
    }, 150_000);
    record('the rollout completes in the generator', roll.ok, roll.detail);
    await sleep(12_000);
    const ver = await poll(async () => {
      const recent = await q(`count by (instance, service_version) (last_over_time(v8js_memory_heap_used_bytes{lab_run_id="${runId}"}[20s]))`);
      const versions = recent.map((r) => `${r.metric.instance.slice(-5)}=${r.metric.service_version}`);
      const ok = recent.length >= ROLLBACK.replicas && recent.every((r) => r.metric.service_version === '2026.11.3');
      return { ok, detail: versions.join(' ') };
    });
    record('service_version changed on every pod in Prometheus', ver.ok, ver.detail);
  } catch (e) {
    record('rollout to the new state', false, e.message);
  }
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nSim smoke test (run ${runId})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
