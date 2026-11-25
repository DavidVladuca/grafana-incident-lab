// End-to-end check of the real backend (npm run real:smoke). Needs obs:up and real:up. Takes about 8 minutes: it plays the start of
// incident 1 (n-root) on the cluster and waits for the leak to end in a real OOMKilled.
//   1. POST /run to lab-operator with INITIAL_STATE, a short warm-up, and wait until the starting state is rolled out
//   2. check the catalogue's metrics, labels, logs and traces for the run in Prometheus, Loki and Tempo
//   3. wait for the first OOMKilled and check it: Kubernetes status, event line, restart counter, timing window of the calibration
//   4. scan every label value, log stream and span attribute of the run for giveaways
// Zero dependencies. Exit code 1 if any check fails.
import { INITIAL_STATE } from '../../src/sim/contract.ts';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const h = '127.0.0.1';
const op = `http://${h}:4410`;
const prom = `http://${h}:${env.PROMETHEUS_PORT}`;
const loki = `http://${h}:${env.LOKI_PORT}`;
const tempo = `http://${h}:${env.TEMPO_PORT}`;
const warmupMin = Number(process.env.SMOKE_WARMUP_MIN ?? 0.5);
const oomWindowMin = [4, 6]; // calibration target of step 2: first OOMKilled 4-6 minutes after the deploy at 512 MiB, x1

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
    await sleep(3000);
  }
  return last;
}
const q = (query) => getJson(`${prom}/api/v1/query?${new URLSearchParams({ query })}`).then((j) => j.data.result);
const lokiQuery = async (query, minutes = 30, limit = 200) => {
  const now = BigInt(Date.now()) * 1_000_000n;
  const params = new URLSearchParams({ query, start: String(now - BigInt(minutes) * 60_000_000_000n), end: String(now), limit: String(limit) });
  return (await getJson(`${loki}/loki/api/v1/query_range?${params}`)).data.result;
};

// ---- 1. start the run
const ROLLBACK = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false };
const onlyRollback = process.env.SMOKE_ONLY_ROLLBACK === '1'; // test the fix on the run that is already active
let runId;
try {
  await getJson(`${op}/health`);
  if (onlyRollback) throw new Error('skipped');
  const start = await getJson(`${op}/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: INITIAL_STATE, scenario: 'incident-1', backfillMinutes: 20, warmupMinutes: warmupMin }) });
  runId = start.runId;
  record('POST /run starts a run on the real backend', /^r-\d{8}-\d{6}$/.test(runId), `run ${runId}`);
} catch (e) {
  if (!onlyRollback) record('POST /run starts a run on the real backend', false, e.message);
}
if (onlyRollback) runId = (await getJson(`${op}/state`)).runId;

let deployedAt = 0;
if (runId && !onlyRollback) {
  const rolled = await poll(async () => {
    const st = await getJson(`${op}/state`);
    const pods = st.runtime.pods.filter((p) => p.ready);
    const ok = st.phase === 'running' && st.settled && pods.length === 2 && pods.every((p) => p.version === '2026.11.2');
    if (ok) deployedAt = Date.parse(st.appliedAt);
    return { ok, detail: ok ? `${pods.length} pods on 2026.11.2 (phase ${st.phase})` : `${st.phase}: ${st.error ?? st.runtime.pods.map((p) => `${p.version}/${p.ready}`).join(' ')}` };
  }, (warmupMin + 6) * 60_000);
  record('the starting state is rolled out after the warm-up, every pod on the new release', rolled.ok, rolled.detail);
}

if (deployedAt && !onlyRollback) {
  await sleep(45_000);
  // ---- 2. catalogue: metrics, labels
  const expect = [
    'http_server_request_duration_seconds_bucket', 'http_server_active_requests', 'v8js_memory_heap_used_bytes', 'v8js_memory_heap_limit_bytes',
    'v8js_gc_duration_seconds_bucket', 'nodejs_eventloop_delay_p99_seconds', 'db_client_connection_count', 'db_client_connection_max',
    'db_client_connection_pending_requests', 'db_client_connection_wait_time_seconds_bucket', 'db_client_operation_duration_seconds_bucket',
    'shop_db_queries_per_request_bucket', 'http_client_request_duration_seconds_bucket', 'shop_payment_attempts_total', 'shop_orders_placed_total',
    'container_memory_working_set_bytes', 'k8s_container_memory_limit_bytes', 'container_cpu_usage', 'k8s_container_restarts',
    'k8s_deployment_desired', 'k8s_deployment_available',
  ];
  const m = await poll(async () => {
    const rows = await q(`count by (__name__, job) ({lab_run_id="${runId}"})`);
    const have = new Set(rows.map((r) => `${r.metric.job}|${r.metric.__name__}`));
    const missing = expect.filter((n) => !have.has(`wintergear/shop-api|${n}`));
    return { ok: !missing.length, detail: missing.length ? `missing: ${missing.join(', ')}` : `${expect.length} shop-api metrics present` };
  });
  record('Prometheus has the catalogue metrics for shop-api, with the same names', m.ok, m.detail);

  const lab = await poll(async () => {
    const r = (await q(`http_server_request_duration_seconds_count{lab_run_id="${runId}",http_route="/api/checkout",http_response_status_code="200"}`))[0]?.metric;
    if (!r) return { ok: false, detail: 'no checkout series yet' };
    const want = { job: 'wintergear/shop-api', service_namespace: 'wintergear', deployment_environment_name: 'production', cloud_region: 'eu-west-1', lab_run_id: runId, http_request_method: 'POST' };
    const bad = Object.entries(want).filter(([k, v]) => r[k] !== v).map(([k]) => k);
    const missing = ['instance', 'service_version'].filter((k) => !r[k]);
    const k8sSeries = (await q(`k8s_container_restarts{lab_run_id="${runId}",job="wintergear/shop-api"}`))[0]?.metric;
    const k8sBad = !k8sSeries ? ['k8s_container_restarts'] : ['instance', 'service_version'].filter((k) => !k8sSeries[k]);
    const all = [...bad, ...missing, ...k8sBad];
    return { ok: !all.length, detail: all.length ? `wrong or missing labels: ${all.join(', ')}` : 'promoted labels present on app and cluster series' };
  });
  record('metric labels follow the conventions', lab.ok, lab.detail);

  const traffic = await poll(async () => {
    const rates = await q(`sum by (http_route) (rate(http_server_request_duration_seconds_count{lab_run_id="${runId}"}[1m]))`);
    const total = rates.reduce((a, r) => a + Number(r.value[1]), 0);
    const checkout = Number(rates.find((r) => r.metric.http_route === '/api/checkout')?.value[1] ?? 0);
    return { ok: total > 360 && total < 440 && checkout > 16 && checkout < 24, detail: `${total.toFixed(0)} req/s, ${checkout.toFixed(1)} checkouts/s` };
  }, 120000);
  record('traffic is the generator\'s mix at x1: about 400 req/s, about 20 checkouts/s', traffic.ok, traffic.detail);

  const dbp95 = await poll(async () => {
    const v = Number((await q(`histogram_quantile(0.95, sum by (le) (rate(db_client_operation_duration_seconds_bucket{lab_run_id="${runId}",db_operation_name="SELECT"}[1m])))`))[0]?.value[1] ?? NaN);
    return { ok: v < 0.1, detail: `p95 ${(v * 1000).toFixed(1)} ms` };
  }, 150000); // the fresh database is busy for a minute (autovacuum analyses it, buffers are cold)
  record('database latency is normal while the leak builds (SELECT p95 under 100 ms)', dbp95.ok, dbp95.detail);

  // exemplar -> trace
  const ex = await poll(async () => {
    const now = Math.floor(Date.now() / 1000);
    const j = await getJson(`${prom}/api/v1/query_exemplars?${new URLSearchParams({ query: `http_server_request_duration_seconds_bucket{lab_run_id="${runId}"}`, start: String(now - 600), end: String(now) })}`);
    const e = j.data.flatMap((s) => s.exemplars)[0];
    if (!e) return { ok: false, detail: 'no exemplar yet' };
    const t = await getJson(`${tempo}/api/traces/${e.labels.trace_id}`);
    return { ok: JSON.stringify(t).includes('http.route'), detail: `exemplar trace ${e.labels.trace_id}` };
  }, 60000);
  record('an exemplar on http_server_request_duration_seconds links to a real trace', ex.ok, ex.detail);

  // ---- logs and traces
  const lg = await poll(async () => {
    const result = await lokiQuery(`{service_name="shop-api"} | lab_run_id="${runId}" |= "/api/"`);
    const stream = result.find((s) => s.stream.trace_id)?.stream;
    if (!stream) return { ok: false, detail: 'no request log with a trace ID yet' };
    const t = await getJson(`${tempo}/api/traces/${stream.trace_id}`);
    return { ok: JSON.stringify(t).includes('http.route'), detail: `log trace ${stream.trace_id} resolves in Tempo` };
  });
  record('Loki has shop-api request logs whose trace ID resolves in Tempo', lg.ok, lg.detail);

  const tr = await poll(async () => {
    const now = Math.floor(Date.now() / 1000);
    const find = async (name) => (await getJson(`${tempo}/api/search?${new URLSearchParams({ q: `{ resource.service.name = "shop-api" && resource.lab.run_id = "${runId}" && name = "${name}" && status != error }`, limit: '10', start: String(now - 900), end: String(now) })}`)).traces ?? [];
    const spanNames = async (id) => (await getJson(`${tempo}/api/traces/${id}`)).batches.flatMap((b) => b.scopeSpans.flatMap((s) => s.spans)).sort((a, b) => (BigInt(a.startTimeUnixNano) < BigInt(b.startTimeUnixNano) ? -1 : 1)).map((s) => s.name);
    const wantCheckout = ['pool.acquire', 'db.availability_check', 'SELECT inventory', 'BEGIN', 'UPDATE inventory', 'POST', 'INSERT orders', 'COMMIT'];
    const checkouts = await find('POST /api/checkout');
    let okCheckout = false;
    for (const t of checkouts) {
      const names = await spanNames(t.traceID);
      if (wantCheckout.every((n) => names.includes(n))) okCheckout = true; // spans of one millisecond have no reliable order, so presence only
    }
    const avail = await find('GET /api/products/{id}/availability');
    let okAvail = false;
    for (const t of avail) {
      const names = await spanNames(t.traceID);
      if (names.includes('pool.acquire') && names.includes('db.availability_check') && names.includes('SELECT reservations')) okAvail = true;
    }
    return { ok: okCheckout && okAvail, detail: `checkout trace ${okCheckout ? 'ok' : 'missing'} (${checkouts.length} found), availability trace ${okAvail ? 'ok' : 'missing'} (${avail.length} found)` };
  });
  record('Tempo has the catalogue\'s span trees for checkout and availability', tr.ok, tr.detail);

  // ---- 3. wait for the first OOMKilled
  const oom = await poll(async () => {
    const result = await lokiQuery(`{service_name="k8s-events"} | lab_run_id="${runId}" | k8s_event_reason="OOMKilled"`, 30, 20);
    const entries = result.flatMap((s) => s.values.map((v) => ({ t: Number(BigInt(v[0]) / 1_000_000n), line: v[1], stream: s.stream })));
    if (!entries.length) return { ok: false, detail: 'no OOMKilled event yet' };
    entries.sort((a, b) => a.t - b.t);
    return { ok: true, detail: '', first: entries[0] };
  }, 9 * 60_000);
  if (oom.ok) {
    const minutes = (oom.first.t - deployedAt) / 60_000;
    record('the leak ends in a real OOMKilled within the calibration window (4-6 min after the deploy at 512 MiB)', minutes >= oomWindowMin[0] && minutes <= oomWindowMin[1], `${minutes.toFixed(1)} min after the deploy`);
    const s = oom.first.stream;
    record('the OOMKilled event has the catalogue\'s line and labels', /^Container shop-api was OOMKilled \(exit code 137\), memory limit 512Mi$/.test(oom.first.line) && s.k8s_event_type === 'Warning' && s.k8s_object_kind === 'Pod' && s.service_name === 'k8s-events' && !!s.k8s_pod_label_version, `${oom.first.line} [${s.k8s_object_name}, version ${s.k8s_pod_label_version}]`);
  } else record('the leak ends in a real OOMKilled within the calibration window (4-6 min after the deploy at 512 MiB)', false, oom.detail);
  const restarts = await poll(async () => {
    const n = Number((await q(`max(k8s_container_restarts{lab_run_id="${runId}",job="wintergear/shop-api"})`))[0]?.value[1] ?? 0);
    return { ok: n >= 1, detail: `max ${n}` };
  }, 60000);
  record('k8s_container_restarts counts the restart', restarts.ok, restarts.detail);
  const heap = Number((await q(`max_over_time(max(v8js_memory_heap_used_bytes{lab_run_id="${runId}",service_version="2026.11.2"})[10m:15s])`))[0]?.value[1] ?? 0) / 1048576;
  record('the heap climbed towards its limit before the kill', heap > 300, `peak ${heap.toFixed(0)} MiB of a 472 MiB limit`);
  const lim = Number((await q(`max(v8js_memory_heap_limit_bytes{lab_run_id="${runId}",service_version="2026.11.2"})`))[0]?.value[1] ?? 0) / 1048576;
  record('the runtime reports its heap limit from the container limit', lim > 440 && lim < 500, `${lim.toFixed(0)} MiB`);
  const gc = Number((await q(`max(rate(v8js_gc_duration_seconds_sum{lab_run_id="${runId}",service_version="2026.11.2"}[1m]))`))[0]?.value[1] ?? 0);
  record('garbage collection time is recorded and non-zero', gc > 0, `${(gc * 100).toFixed(1)}% of wall time at most`);

  // ---- 4. giveaway scan: label values, log streams and metadata, span attributes
  const bad = /new-leaky|new-safe|legacy|leak|defect|synthetic|simulat|lab-system|otel-agent|otelcol|operator|bk6b|kind-|control-plane|n-root|incident|chaos/i;
  const hits = [];
  const sel = `{lab_run_id="${runId}"}`;
  const labels = (await getJson(`${prom}/api/v1/labels?${new URLSearchParams({ 'match[]': sel })}`)).data;
  for (const l of labels) {
    const vals = (await getJson(`${prom}/api/v1/label/${l}/values?${new URLSearchParams({ 'match[]': sel })}`)).data;
    for (const v of vals) if (bad.test(v)) hits.push(`prometheus ${l}=${v}`);
  }
  for (const svc of ['shop-api', 'k8s-events']) {
    for (const s of await lokiQuery(`{service_name="${svc}"} | lab_run_id="${runId}"`, 30, 500)) {
      for (const [k, v] of Object.entries(s.stream)) if (bad.test(v) || bad.test(k)) hits.push(`loki ${svc} ${k}=${v}`);
      for (const [, line] of s.values) if (bad.test(line)) hits.push(`loki ${svc} line: ${line.slice(0, 80)}`);
    }
  }
  const now = Math.floor(Date.now() / 1000);
  const traces = (await getJson(`${tempo}/api/search?${new URLSearchParams({ q: `{ resource.lab.run_id = "${runId}" }`, limit: '30', start: String(now - 1200), end: String(now) })}`)).traces ?? [];
  for (const t of traces) {
    const text = JSON.stringify(await getJson(`${tempo}/api/traces/${t.traceID}`));
    const m2 = text.match(new RegExp(bad.source, 'i'));
    if (m2) hits.push(`tempo ${t.traceID}: ${m2[0]}`);
  }
  record('no giveaway in any Prometheus label, Loki stream or line, or sampled span', !hits.length, hits.length ? [...new Set(hits)].slice(0, 6).join('; ') : `${labels.length} labels, ${traces.length} traces scanned`);
}

// ---- 5. the fix: PUT /state with the rollback state rolls every pod to the safe release and the operator reports settled
if (runId && (deployedAt || onlyRollback)) {
  try {
    const put = await getJson(`${op}/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ROLLBACK) });
    record('PUT /state accepts the rollback and plans a rolling deploy', put.transitions.some((t) => t.kind === 'rolling-deploy'), put.transitions.map((t) => t.kind).join(', '));
    const roll = await poll(async () => {
      const st = await getJson(`${op}/state`);
      const pods = st.runtime.pods.filter((p) => p.ready);
      const done = st.settled && pods.length === ROLLBACK.replicas && pods.every((p) => p.version === '2026.11.3');
      return { ok: done, detail: done ? `${pods.length} pods on 2026.11.3, settled` : `settled=${st.settled} ${st.runtime.pods.map((p) => `${p.version}/${p.ready}`).join(' ')}` };
    }, 240_000);
    record('the rollout completes and GET /state reports settled', roll.ok, roll.detail);
    await sleep(30_000);
    const ver = await q(`count by (instance, service_version) (last_over_time(v8js_memory_heap_used_bytes{lab_run_id="${runId}"}[30s]))`);
    record('service_version is the new version on every pod in Prometheus', ver.length >= 2 && ver.every((r) => r.metric.service_version === '2026.11.3'), ver.map((r) => `${r.metric.instance.slice(-5)}=${r.metric.service_version}`).join(' '));
    await sleep(60_000);
    const heapAfter = Number((await q(`max(v8js_memory_heap_used_bytes{lab_run_id="${runId}",service_version="2026.11.3"})`))[0]?.value[1] ?? NaN) / 1048576;
    record('the safe release holds its heap steady after the rollback', heapAfter < 200, `${heapAfter.toFixed(0)} MiB`);
  } catch (e) {
    record('rollback to the safe release', false, e.message);
  }
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nReal backend smoke test (run ${runId ?? 'none'})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
