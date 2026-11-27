// Sends one metric, one log and one trace through the collector, then queries all three back.
// Zero dependencies. Exit code 1 if any check fails.
import { randomBytes } from 'node:crypto';
import { loadEnv } from './lib.mjs';

const env = loadEnv();
const h = '127.0.0.1';
const otlp = `http://${h}:${env.OTLP_HTTP_PORT}`;
const tempo = `http://${h}:${env.TEMPO_PORT}`;
const loki = `http://${h}:${env.LOKI_PORT}`;
const prom = `http://${h}:${env.PROMETHEUS_PORT}`;
const grafana = `http://${h}:${env.GRAFANA_PORT}`;
const authHeader = 'Basic ' + Buffer.from(`${env.GRAFANA_ADMIN_USER}:${env.GRAFANA_ADMIN_PASSWORD}`).toString('base64');
const timeoutMs = Number(process.env.SMOKE_TIMEOUT ?? 60) * 1000;

const traceId = randomBytes(16).toString('hex');
const spanId = randomBytes(8).toString('hex');
const runId = `smoke-${Date.now()}`;
const nowNs = BigInt(Date.now()) * 1_000_000n;

const attrs = {
  'service.name': 'smoke-test',
  'service.namespace': 'smoke',
  'service.version': '0.0.0-smoke',
  'service.instance.id': 'smoke-test-1',
  'deployment.environment.name': 'test',
  'cloud.region': 'eu-west-1',
  'lab.run_id': runId,
  'lab.source': 'smoke',
};
const resource = { attributes: Object.entries(attrs).map(([key, v]) => ({ key, value: { stringValue: v } })) };

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
}

async function post(path, body) {
  const r = await fetch(`${otlp}/v1/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status} ${await r.text()}`);
}

async function poll(fn) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last.ok) return last;
    } catch (e) {
      last = { ok: false, detail: e.message };
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return last ?? { ok: false, detail: 'timeout' };
}

const getJson = async (url, headers = {}) => {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`);
  return r.json();
};

// 1. Send one of each signal through the collector
try {
  await post('traces', { resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'smoke' }, spans: [{ traceId, spanId, name: 'smoke-span', kind: 2, startTimeUnixNano: String(nowNs), endTimeUnixNano: String(nowNs + 20_000_000n) }] }] }] });
  await post('logs', { resourceLogs: [{ resource, scopeLogs: [{ scope: { name: 'smoke' }, logRecords: [{ timeUnixNano: String(nowNs), severityText: 'INFO', body: { stringValue: `smoke log ${runId}` }, traceId, spanId }] }] }] });
  await post('metrics', { resourceMetrics: [{ resource, scopeMetrics: [{ scope: { name: 'smoke' }, metrics: [{ name: 'smoke.test.value', unit: '{check}', gauge: { dataPoints: [{ timeUnixNano: String(nowNs), asDouble: 1 }] } }] }] }] });
  record('collector accepts OTLP (traces, logs, metrics)', true, otlp);
} catch (e) {
  record('collector accepts OTLP (traces, logs, metrics)', false, e.message);
}

if (results[0].ok) {
  // 2. Tempo
  const t = await poll(async () => {
    const j = await getJson(`${tempo}/api/traces/${traceId}`);
    const found = JSON.stringify(j).includes('smoke-span');
    return { ok: found, detail: found ? `trace ${traceId}` : 'trace not found yet' };
  });
  record('trace queryable in Tempo', t.ok, t.detail);

  // 3. Loki: the log must be found by trace ID and carry trace_id/span_id
  const l = await poll(async () => {
    const q = new URLSearchParams({ query: `{service_name="smoke-test"} | trace_id="${traceId}"`, start: String(nowNs - 600_000_000_000n), end: String(nowNs + 600_000_000_000n), limit: '5' });
    const j = await getJson(`${loki}/loki/api/v1/query_range?${q}`);
    const stream = j.data.result[0];
    if (!stream) return { ok: false, detail: 'log not found yet' };
    const s = stream.stream;
    const ok = s.trace_id === traceId && s.span_id === spanId;
    return { ok, detail: ok ? 'log carries trace_id and span_id' : `labels: ${JSON.stringify(s)}` };
  });
  record('log queryable in Loki and linked to the trace by trace ID', l.ok, l.detail);

  // Loki index labels: promoted ones present, high-cardinality ones absent
  try {
    const labels = (await getJson(`${loki}/loki/api/v1/labels`)).data;
    const want = ['service_name', 'service_namespace', 'deployment_environment_name', 'cloud_region'];
    const forbidden = ['trace_id', 'span_id', 'lab_run_id', 'service_version', 'service_instance_id'];
    const missing = want.filter((x) => !labels.includes(x));
    const extra = forbidden.filter((x) => labels.includes(x));
    const ok = !missing.length && !extra.length;
    record('Loki index labels match conventions', ok, ok ? want.join(', ') : `missing: [${missing}] unexpected: [${extra}]`);
  } catch (e) {
    record('Loki index labels match conventions', false, e.message);
  }

  // 4. Prometheus: metric found by run ID with all promoted labels
  const p = await poll(async () => {
    const j = await getJson(`${prom}/api/v1/query?query=${encodeURIComponent(`smoke_test_value{lab_run_id="${runId}"}`)}`);
    const m = j.data.result[0]?.metric;
    if (!m) return { ok: false, detail: 'metric not found yet' };
    const expect = { job: 'smoke/smoke-test', instance: 'smoke-test-1', service_namespace: 'smoke', service_version: '0.0.0-smoke', deployment_environment_name: 'test', cloud_region: 'eu-west-1', lab_run_id: runId };
    const bad = Object.entries(expect).filter(([k, v]) => m[k] !== v).map(([k]) => k);
    return { ok: !bad.length, detail: bad.length ? `wrong or missing labels: ${bad.join(', ')} (got ${JSON.stringify(m)})` : 'promoted labels present' };
  });
  record('metric queryable in Prometheus with promoted labels', p.ok, p.detail);
}

// 5. Grafana data sources and correlation settings
try {
  for (const uid of ['prometheus', 'loki', 'tempo']) {
    const j = await getJson(`${grafana}/api/datasources/uid/${uid}/health`, { authorization: authHeader });
    record(`Grafana health: ${uid}`, j.status === 'OK', j.message);
  }
  const ds = (uid) => getJson(`${grafana}/api/datasources/uid/${uid}`, { authorization: authHeader });
  const [pr, lo, te] = await Promise.all([ds('prometheus'), ds('loki'), ds('tempo')]);
  record('Grafana link: log line -> trace', lo.jsonData.derivedFields?.some((f) => f.datasourceUid === 'tempo' && f.matcherRegex === 'trace_id') ?? false);
  record('Grafana link: trace -> logs', te.jsonData.tracesToLogsV2?.datasourceUid === 'loki');
  record('Grafana link: exemplar -> trace', pr.jsonData.exemplarTraceIdDestinations?.some((d) => d.datasourceUid === 'tempo') ?? false);
} catch (e) {
  record('Grafana checks', false, e.message);
}

// 6. Player view: anonymous players see the player dashboards and nothing from the Internal folder
try {
  const anon = async (path) => {
    const r = await fetch(`${grafana}${path}`, { signal: AbortSignal.timeout(10000) });
    return { status: r.status, json: await r.json().catch(() => ({})) };
  };
  const dashboards = (await anon('/api/search?type=dash-db')).json;
  const uids = Array.isArray(dashboards) ? dashboards.map((d) => d.uid).sort() : [];
  const want = ['wg-kubernetes', 'wg-overview', 'wg-postgres', 'wg-shop-api'];
  record('anonymous players see exactly the four player dashboards', JSON.stringify(uids) === JSON.stringify(want), uids.join(', '));
  const sim = await anon('/api/dashboards/uid/simulator');
  const health = await anon('/api/dashboards/uid/stack-health');
  record('anonymous players cannot open the Internal dashboards', sim.status !== 200 && health.status !== 200, `simulator HTTP ${sim.status}, stack-health HTTP ${health.status}`);
} catch (e) {
  record('Grafana player view', false, e.message);
}

const w = Math.max(...results.map((r) => r.name.length));
console.log(`\nSmoke test (run ${runId}, trace ${traceId})\n`);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(w)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failed ? 1 : 0;
