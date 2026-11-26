// Check of the remaining controls on the real backend (npm run real:smoke:controls). Needs obs:up and real:up. About 15 minutes, at x1 traffic.
// Starts a run on the safe release, then applies the controls one by one through lab-operator and checks the real effect:
//   the Redis cache (hits, one shared expiry, the miss burst), the checkout limiter (429s), client retries with and without back-off,
//   the statement timeout, and the rolling-restart CronJob.
import { execFileSync } from 'node:child_process';
import { INITIAL_STATE } from '../../src/sim/contract.ts';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const h = '127.0.0.1';
const op = `http://${h}:4410`;
const prom = `http://${h}:${env.PROMETHEUS_PORT}`;
const loki = `http://${h}:${env.LOKI_PORT}`;
const tempo = `http://${h}:${env.TEMPO_PORT}`;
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
const range = async (query, seconds, step = 15) => {
  const end = Math.floor(Date.now() / 1000);
  const j = await getJson(`${prom}/api/v1/query_range?${new URLSearchParams({ query, start: String(end - seconds), end: String(end), step: String(step) })}`);
  return (j.data.result[0]?.values ?? []).map(([t, v]) => [Number(t), Number(v)]);
};
const logs = async (query, minutes = 15) => {
  const now = BigInt(Date.now()) * 1_000_000n;
  const params = new URLSearchParams({ query, start: String(now - BigInt(minutes) * 60_000_000_000n), end: String(now), limit: '20' });
  return (await getJson(`${loki}/loki/api/v1/query_range?${params}`)).data.result;
};
const kubectl = (...args) => execFileSync('kubectl', ['--context', 'kind-prod', ...args], { encoding: 'utf8', timeout: 30000 }).trim();
const put = (path, body) => getJson(`${op}${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const settle = (ms = 300000) => poll(async () => ({ ok: (await getJson(`${op}/state`)).settled, detail: '' }), ms);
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
  await apply({ release: 'new-safe', memoryLeak: false });
  await settle();
  await sleep(30000);

  // ---- cache
  const t0 = await apply({ cache: 'naive-5min' });
  record('PUT /state plans a cache start', t0.transitions.some((x) => x.kind === 'sidecar'), t0.transitions.map((x) => x.kind).join(', '));
  await settle();
  const redisUp = await poll(async () => {
    const hits = await val(`sum(rate(shop_cache_requests_total{${L},cache_result="hit"}[1m]))`);
    const miss = await val(`sum(rate(shop_cache_requests_total{${L},cache_result="miss"}[1m]))`);
    return { ok: hits > 5 && miss > 0, detail: `hits ${hits.toFixed(1)}/s, misses ${miss.toFixed(1)}/s` };
  }, 240000);
  record('shop-api uses the cache: hits and misses are counted', redisUp.ok, redisUp.detail);
  const names = ['redis_keyspace_hits_total', 'redis_keyspace_misses_total', 'redis_commands_processed_total', 'redis_commands_per_second', 'redis_keys_expired_total', 'redis_db_keys', 'redis_clients_connected', 'redis_memory_used_bytes'];
  const have = new Set((await q(`count by (__name__) ({${L},job="wintergear/redis"})`)).map((r) => r.metric.__name__));
  const missing = names.filter((n) => !have.has(n));
  record('Prometheus has the catalogue metrics for redis', !missing.length, missing.length ? `missing: ${missing.join(', ')}` : `${names.length} present`);
  const rl = await poll(async () => {
    const res = await logs(`{service_name="redis"} |~ "Ready to accept connections"`);
    return { ok: res.length > 0, detail: res[0]?.values[0]?.[1]?.slice(0, 60) ?? 'none' };
  }, 60000);
  record('the Redis log shows it started', rl.ok, rl.detail);
  const tr = await poll(async () => {
    const j = await getJson(`${tempo}/api/search?${new URLSearchParams({ q: '{ span.db.system.name = "redis" }', limit: '5' })}`);
    return { ok: (j.traces ?? []).length > 0, detail: `${(j.traces ?? []).length} traces with a Redis span` };
  }, 120000);
  record('traces carry the Redis lookups', tr.ok, tr.detail);

  // all keys expire at the same five-minute mark: the miss ratio jumps and the key count drops at once
  const expired = await poll(async () => {
    const n = await val(`increase(redis_keys_expired_total{${L}}[2m])`);
    return { ok: n > 500, detail: `${n.toFixed(0)} keys expired in the last 2 min` };
  }, 360000);
  record('at the shared expiry the keys expire together', expired.ok, expired.detail);
  const ratio = await range(`sum(rate(shop_cache_requests_total{${L},cache_result="miss"}[15s])) / sum(rate(shop_cache_requests_total{${L}}[15s]))`, 420);
  const finite = ratio.filter(([, v]) => Number.isFinite(v));
  const sorted = finite.map(([, v]) => v).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? NaN;
  const peak = sorted[sorted.length - 1] ?? NaN;
  record('the miss ratio bursts at the expiry', peak > median * 2.5 && median < 0.3, `median ${(median * 100).toFixed(0)}%, peak ${(peak * 100).toFixed(0)}%`);
  const keysRange = await range(`sum(redis_db_keys{${L}})`, 420);
  const kv = keysRange.map(([, v]) => v).filter(Number.isFinite);
  record('the key count drops at the expiry and refills', kv.length > 4 && Math.max(...kv) > 1000 && Math.min(...kv.slice(Math.floor(kv.length / 3))) < Math.max(...kv) * 0.5, `max ${Math.max(...kv)}, min after fill ${Math.min(...kv.slice(Math.floor(kv.length / 3)))}`);

  // ---- limiter
  await apply({ replicas: 2 });
  await settle();
  const t1 = await apply({ admissionRps: 10 });
  record('PUT /state plans a configuration change for the limiter', t1.transitions.some((x) => x.kind === 'config-rollout'), t1.transitions.map((x) => x.kind).join(', '));
  await settle();
  const limited = await poll(async () => {
    const r429 = await val(`sum(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout",http_response_status_code="429"}[1m]))`);
    const ok = await val(`sum(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout",http_response_status_code="200"}[1m]))`);
    return { ok: r429 > 5 && ok > 5 && ok < 13, detail: `429: ${r429.toFixed(1)}/s, admitted: ${ok.toFixed(1)}/s (limit 10)` };
  }, 240000);
  record('checkout is limited to the configured rate and the rest get 429', limited.ok, limited.detail);
  const immediate = await val(`sum(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout"}[1m]))`);
  const retried = await poll(async () => {
    const res = await logs(`{service_name="shop-api"} |= "POST /api/checkout 429" | http_request_resend_count != "0"`, 10);
    return { ok: res.length > 0, detail: `${res.length} stream(s) with a retried 429` };
  }, 60000);
  record('rejected checkouts come back as retries (resend count in the log)', retried.ok, retried.detail);
  const cc = await getJson(`${op}/client-config`);
  record('clients retry at once by default', cc.clientBackoff === false, JSON.stringify(cc));
  await apply({ clientBackoff: true });
  await settle();
  const cc2 = await getJson(`${op}/client-config`);
  record('the client setting changes to back-off', cc2.clientBackoff === true, JSON.stringify(cc2));
  await sleep(90000);
  const spaced = await val(`sum(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout"}[1m]))`);
  const peakBurst = Math.max(0, ...(await range(`max(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout",http_response_status_code="429"}[5s]))`, 60, 5)).map(([, v]) => v).filter(Number.isFinite));
  record('checkout attempts keep arriving with back-off on (rates over 1 min)', spaced > 0, `${immediate.toFixed(1)}/s retrying at once, ${spaced.toFixed(1)}/s with back-off (429 peak ${peakBurst.toFixed(1)}/s)`);
  await apply({ admissionRps: null, clientBackoff: false });
  await settle();

  // ---- statement timeout
  await apply({ sqlTimeoutSec: 1 });
  await settle();
  const st = kubectl('-n', 'wintergear', 'exec', 'postgres-0', '--', 'psql', '-U', 'shop', '-d', 'shop', '-tAc', 'SHOW statement_timeout');
  record('the statement timeout is set on the database', st === '1s', st);
  await apply({ sqlTimeoutSec: 2 });

  // ---- rolling restart
  const podsBefore = (await getJson(`${op}/state`)).runtime.pods.map((p) => p.name).sort();
  const t2 = await apply({ restartEveryMin: 1 });
  record('PUT /state plans a restart schedule', t2.transitions.some((x) => x.kind === 'restart-schedule'), t2.transitions.map((x) => x.description).join(' | '));
  const cj = kubectl('-n', 'wintergear', 'get', 'cronjob', 'shop-api-restart', '-o', 'jsonpath={.spec.schedule}');
  record('a CronJob exists in wintergear', /^\d+-59\/1/.test(cj) || cj.includes('*'), cj);
  const ev = await poll(async () => {
    const a = await logs(`{service_name="k8s-events"} |= "Rolling restart triggered by CronJob shop-api-restart"`, 10);
    const b = await logs(`{service_name="k8s-events"} |= "Created job shop-api-restart-"`, 10);
    return { ok: a.length > 0 && b.length > 0, detail: `restart events ${a.length}, job events ${b.length}` };
  }, 200000);
  record('the CronJob runs and its events reach Loki', ev.ok, ev.detail);
  const replaced = await poll(async () => {
    const now = (await getJson(`${op}/state`)).runtime.pods.map((p) => p.name).sort();
    return { ok: now.length >= podsBefore.length && podsBefore.every((n) => !now.includes(n)), detail: `${podsBefore.join(', ')} -> ${now.join(', ')}` };
  }, 240000);
  record('every shop-api pod was replaced by the restart', replaced.ok, replaced.detail);
  await apply({ restartEveryMin: null });
  let gone = false;
  try {
    kubectl('-n', 'wintergear', 'get', 'cronjob', 'shop-api-restart');
  } catch {
    gone = true;
  }
  record('removing the schedule deletes the CronJob', gone);
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nReal controls smoke test (run ${runId ?? 'none'})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
