// Incident 2 at x5 traffic on the real backend (npm run real:smoke:x5). Needs obs:up and real:up. About 6 minutes.
// The safe release at x5 without the index: the database saturates, availability is slow, checkout still exceeds 80 req/s.
// Then the index build: the shop recovers at about 2,000 req/s.
import { INITIAL_STATE } from '../../src/sim/contract.ts';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const op = `http://127.0.0.1:4410`;
const prom = `http://127.0.0.1:${env.PROMETHEUS_PORT}`;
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
const apply = (patch) => put('/state', (state = { ...state, ...patch }));

const start = await getJson(`${op}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: INITIAL_STATE, scenario: 'baseline', backfillMinutes: 20, warmupMinutes: 0.3 }) });
const runId = start.runId;
const L = `lab_run_id="${runId}"`;
record('POST /run starts a run', !!runId, runId);
const up = await poll(async () => {
  const s = await getJson(`${op}/state`);
  return { ok: s.phase === 'running' && s.settled, detail: s.phase };
}, 420000);
record('the run reaches running and settled', up.ok, up.detail);

const avail = `histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{${L},http_route=~".*availability"}[1m])))`;
const cpuQ = `system_cpu_utilization_ratio{${L}}`;
if (up.ok) {
  await apply({ release: 'new-safe', memoryLeak: false });
  await settle();
  await getJson(`${op}/scenario/preset/incident-2`, { method: 'POST' });
  const sick = await poll(async () => {
    const cpu = await val(cpuQ);
    const p95 = await val(avail);
    const co = await val(`sum(rate(http_server_request_duration_seconds_count{${L},http_route="/api/checkout"}[1m]))`);
    return { ok: cpu > 0.9 && p95 > 1 && co > 80, detail: `database CPU ${(cpu * 100).toFixed(0)}% of its limit, availability p95 ${p95.toFixed(2)} s, checkout ${co.toFixed(0)} req/s` };
  }, 240000);
  record('at x5 without the index the database saturates, availability is slow and checkout still exceeds 80 req/s', sick.ok, sick.detail);
  await apply({ indexPresent: true });
  await settle();
  const well = await poll(async () => {
    const cpu = await val(cpuQ);
    const p95 = await val(avail);
    const tot = await val(`sum(rate(http_server_request_duration_seconds_count{${L}}[1m]))`);
    return { ok: cpu < 0.7 && p95 < 0.3 && tot > 1700, detail: `database CPU ${(cpu * 100).toFixed(0)}%, availability p95 ${p95.toFixed(2)} s, ${tot.toFixed(0)} req/s` };
  }, 240000);
  record('after the index build the shop recovers at x5 (about 2,000 req/s)', well.ok, well.detail);
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nReal x5 smoke test (run ${runId ?? 'none'})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
