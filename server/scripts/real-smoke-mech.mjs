// Check of the real mechanisms behind incidents 2 and 3 (npm run real:smoke:mech). Needs obs:up and real:up. About 10 minutes, at x1 traffic.
// Starts a run, then applies the fixes one by one through lab-operator and checks the real effect on Postgres, PgBouncer and the shop:
//   index build, Postgres restart (max_connections, database size), PgBouncer, and a slow payment provider with and without the guard.
import { INITIAL_STATE } from '../../src/sim/contract.ts';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const h = '127.0.0.1';
const op = `http://${h}:4410`;
const prom = `http://${h}:${env.PROMETHEUS_PORT}`;
const loki = `http://${h}:${env.LOKI_PORT}`;
const results = [];
const record = (name, ok, detail = '') => results.push({ name, ok, detail });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url, init) {
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), ...init });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${url.split('?')[0]}: ${(await r.text()).slice(0, 160)}`);
  return r.json();
}
async function poll(fn, ms = 90000) {
  const deadline = Date.now() + ms;
  let last = { ok: false, detail: 'timeout' };
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last.ok) return last;
    } catch (e) {
      last = { ok: false, detail: e.message };
    }
    await sleep(4000);
  }
  return last;
}
const q = (query) => getJson(`${prom}/api/v1/query?${new URLSearchParams({ query })}`).then((j) => j.data.result);
const val = async (query) => Number((await q(query))[0]?.value[1] ?? NaN);
const put = (path, body) => getJson(`${op}${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const settle = (ms = 240000) => poll(async () => ({ ok: (await getJson(`${op}/state`)).settled, detail: '' }), ms);
let state = { ...INITIAL_STATE };
const apply = async (patch) => {
  state = { ...state, ...patch };
  return put('/state', state);
};

const start = await getJson(`${op}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: INITIAL_STATE, scenario: 'baseline', backfillMinutes: 20, warmupMinutes: 0.3 }) });
const runId = start.runId;
const L = `lab_run_id="${runId}"`;
record('POST /run starts a run', !!runId, runId);
const up = await poll(async () => {
  const s = await getJson(`${op}/state`);
  return { ok: s.phase === 'running' && s.settled, detail: s.phase };
}, 420000);
record('the run reaches running and settled', up.ok, up.detail);

if (up.ok) {
  // the leaky release would end the run in an OOM: start from the safe one, as after the first fix
  await apply({ release: 'new-safe', memoryLeak: false });
  await settle();
  await sleep(60000);

  // ---- Postgres telemetry names
  const names = ['postgresql_backends', 'postgresql_connection_max', 'postgresql_activity_count', 'postgresql_sequential_scans_total', 'postgresql_index_scans_total', 'postgresql_rows_scanned_total', 'postgresql_operations_total', 'postgresql_commits_total', 'postgresql_rollbacks_total', 'system_cpu_utilization_ratio', 'shop_payment_reconciliation_pending'];
  const have = new Set((await q(`count by (__name__) ({${L}})`)).map((r) => r.metric.__name__));
  const missing = names.filter((n) => !have.has(n));
  record('Prometheus has the catalogue metrics for postgres', !missing.length, missing.length ? `missing: ${missing.join(', ')}` : `${names.length} present`);

  // ---- index
  const before = await val(`sum(rate(postgresql_sequential_scans_total{${L},db_collection_name="reservations"}[1m]))`);
  const latBefore = await val(`histogram_quantile(0.95, sum by (le) (rate(db_client_operation_duration_seconds_bucket{${L},db_collection_name="reservations"}[1m])))`);
  const t = await apply({ indexPresent: true });
  record('PUT /state plans an index build', t.transitions.some((x) => x.kind === 'index-build'), t.transitions.map((x) => x.kind).join(', '));
  await settle();
  const after = await poll(async () => {
    const seq = await val(`sum(rate(postgresql_sequential_scans_total{${L},db_collection_name="reservations"}[1m]))`);
    const idx = await val(`sum(rate(postgresql_index_scans_total{${L},db_collection_name="reservations"}[1m]))`);
    return { ok: seq < 1 && idx > 20, detail: `seq scans ${seq.toFixed(1)}/s, index scans ${idx.toFixed(1)}/s` };
  }, 120000);
  record(`after the index build the queries use it (sequential scans ${before.toFixed(0)}/s before)`, after.ok, after.detail);
  const latAfter = await poll(async () => {
    const v = await val(`histogram_quantile(0.95, sum by (le) (rate(db_client_operation_duration_seconds_bucket{${L},db_collection_name="reservations"}[1m])))`);
    return { ok: v < latBefore / 3, detail: `p95 ${(latBefore * 1000).toFixed(1)} ms -> ${(v * 1000).toFixed(1)} ms` };
  }, 90000);
  record('the availability statement gets much faster', latAfter.ok, latAfter.detail);

  // ---- Postgres restart
  const t2 = await apply({ postgresMaxConnections: 150, dbSize: 'large' });
  record('PUT /state plans a database restart', t2.transitions.some((x) => x.kind === 'database-restart'), t2.transitions.map((x) => x.kind).join(', '));
  await settle();
  const max = await poll(async () => {
    const v = await val(`postgresql_connection_max{${L}}`);
    return { ok: v === 150, detail: `connection_max ${v}` };
  }, 90000);
  record('Postgres restarted with the new max_connections, visible in telemetry', max.ok, max.detail);
  const restartLogs = await poll(async () => {
    const now = BigInt(Date.now()) * 1_000_000n;
    const params = new URLSearchParams({ query: `{service_name="postgres"} |~ "database system is ready to accept connections|received fast shutdown"`, start: String(now - 600_000_000_000n), end: String(now), limit: '10' });
    const res = (await getJson(`${loki}/loki/api/v1/query_range?${params}`)).data.result;
    return { ok: res.length > 0, detail: res[0]?.values[0]?.[1]?.slice(0, 80) ?? 'none' };
  }, 60000);
  record('the restart shows in the Postgres logs', restartLogs.ok, restartLogs.detail);

  // ---- PgBouncer
  const t3 = await apply({ pgBouncer: true });
  record('PUT /state plans a PgBouncer start', t3.transitions.some((x) => x.kind === 'pooler-start'), t3.transitions.map((x) => x.kind).join(', '));
  await settle();
  const pb = await poll(async () => {
    const act = await val(`sum(pgbouncer_clients{${L},state="active"})`);
    const sv = await val(`sum(pgbouncer_servers{${L}})`);
    const back = await val(`sum(postgresql_backends{${L}})`);
    return { ok: sv > 0 && back < 30, detail: `servers ${sv}, active clients ${act}, Postgres backends ${back}` };
  }, 180000);
  record('PgBouncer carries the shop: server connections exist and Postgres sees few backends', pb.ok, pb.detail);

  // ---- slow provider: the convoy, then the guard and the short transaction
  await put('/scenario', { phase: 'incident-3', trafficMultiplier: 1, providers: { primary: { tailLatencyMs: [4000, 6000], errorRate: 0 }, secondary: { tailLatencyMs: null, errorRate: 0 } } });
  const convoy = await poll(async () => {
    const idle = await val(`sum(postgresql_activity_count{${L},postgresql_state="idle_in_transaction"})`);
    const p95 = await val(`histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{${L},http_route="/api/checkout"}[1m])))`);
    return { ok: idle >= 15 && p95 > 3, detail: `idle in transaction ${idle}, checkout p95 ${p95.toFixed(1)} s` };
  }, 180000);
  record('a slow provider with the payment inside the transaction piles up idle-in-transaction sessions', convoy.ok, convoy.detail);
  const waits = await poll(async () => {
    const n = await val(`sum(postgresql_lock_wait_time_seconds_count{${L}})`);
    const st = await val(`sum(postgresql_statement_timeouts_total{${L}})`);
    return { ok: n > 0 && st > 0, detail: `${n} lock waits recorded, ${st} cancelled statements` };
  }, 120000);
  record('lock waits and cancelled statements are counted from the Postgres log', waits.ok, waits.detail);
  await apply({ paymentFlow: 'short-transaction', paymentGuard: 'timeout+breaker', paymentIdempotency: true });
  const guard = await poll(async () => {
    const br = await val(`max(shop_payment_circuit_breaker_state{${L}})`);
    const idle = await val(`sum(postgresql_activity_count{${L},postgresql_state="idle_in_transaction"})`);
    const co = await val(`sum(rate(http_server_request_duration_seconds_count{${L},error_type="circuit_open"}[1m]))`);
    return { ok: br >= 1 && idle < 5 && co > 0, detail: `breaker state ${br}, idle in transaction ${idle}, circuit_open ${co.toFixed(1)}/s` };
  }, 240000);
  record('with the guard and short transactions the breaker opens and the sessions stop piling up', guard.ok, guard.detail);
  const rec = await val(`max(shop_payment_reconciliation_pending{${L}})`);
  record('charges that need reconciliation are counted', rec >= 0, `${rec}`);
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nReal mechanisms smoke test (run ${runId ?? 'none'})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
