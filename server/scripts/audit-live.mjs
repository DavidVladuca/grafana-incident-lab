// Stage K live check (docs/audit/stage-k.md): runs design nodes on a SECOND generator (port 4410, so the lab's own run
// on SIM_PORT is untouched), sends the telemetry through the lab's collector, then evaluates every query on the player
// dashboards against Prometheus and searches Loki and Tempo for what the evidence texts point at.
// Needs the observability stack (npm run obs:up). Runs are named audit-<node>; the player dashboards hide them
// (their run list only shows r-…), so look at them in Explore.
// Usage: node server/scripts/audit-live.mjs [--out live.json] [node ...]   (default: one node per distinct evidence text)
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outFile = outIdx >= 0 ? args[outIdx + 1] : 'audit-live.json';
const onlyIds = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1] === '--out'));

const env = loadEnv();
const PORT = 4410;
const BASE = `http://127.0.0.1:${PORT}`;
const PROM = `http://127.0.0.1:${env.PROMETHEUS_PORT}`;
const LOKI = `http://127.0.0.1:${env.LOKI_PORT}`;
const TEMPO = `http://127.0.0.1:${env.TEMPO_PORT}`;
const PRESET = ['incident-1', 'incident-2', 'incident-3', 'incident-3'];

const design = JSON.parse(readFileSync(join(root, 'grafana_incident_tree_FINAL_ARCHITECTURE.json'), 'utf8'));
const groups = new Map();
for (const [id, n] of Object.entries(design.nodes)) if (n.stage <= 2 && !groups.has(n.evidence)) groups.set(n.evidence, id);
const ids = onlyIds.length ? onlyIds : [...groups.values()];
for (const id of ids) if (!design.nodes[id]) throw new Error(`unknown node ${id}`);

// Every query on the player dashboards.
const dashDir = join(root, 'server', 'observability', 'grafana', 'dashboards', 'wintergear');
const panels = [];
for (const f of readdirSync(dashDir).filter((f) => f.endsWith('.json'))) {
  const d = JSON.parse(readFileSync(join(dashDir, f), 'utf8'));
  const walk = (ps) => {
    for (const p of ps) {
      if (p.panels) walk(p.panels);
      for (const t of p.targets ?? []) if (t.expr && !String(t.datasource?.type ?? t.datasource?.uid).includes('loki') && !t.expr.startsWith('{')) panels.push({ dashboard: d.uid, title: p.title, legend: t.legendFormat, expr: t.expr });
    }
  };
  walk(d.panels);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
const prom = async (expr) => (await get(`${PROM}/api/v1/query?query=${encodeURIComponent(expr)}`)).data.result.map((s) => ({ metric: s.metric, value: Number(s.value[1]) }));
async function loki(expr, fromMs) {
  const j = await get(`${LOKI}/loki/api/v1/query_range?query=${encodeURIComponent(expr)}&start=${fromMs * 1e6}&end=${Date.now() * 1e6}&limit=5000&direction=backward`);
  return j.data.result.flatMap((s) => s.values.map((v) => v[1]));
}
// A small search limit can stop before the earliest minutes of a run, so ask for many traces with one span each.
async function tempo(q, fromMs) {
  const j = await get(`${TEMPO}/api/search?q=${encodeURIComponent(q)}&start=${Math.floor(fromMs / 1000)}&end=${Math.ceil(Date.now() / 1000) + 60}&limit=20000&spss=1`);
  const t = j.traces ?? [];
  const starts = t.map((x) => Number(x.startTimeUnixNano) / 1e6).sort((a, b) => a - b);
  return { count: t.length, maxDurationMs: t.length ? Math.max(...t.map((x) => x.durationMs ?? 0)) : null, first: starts[0] ? new Date(starts[0]).toISOString() : null, last: starts.length ? new Date(starts[starts.length - 1]).toISOString() : null };
}

const gen = spawn(process.execPath, [join(root, 'server', 'sim', 'main.ts')], {
  env: { ...process.env, SIM_PORT: String(PORT), SIM_AUTOSTART: '0', OTLP_ENDPOINT: `http://127.0.0.1:${env.OTLP_HTTP_PORT}` },
  stdio: ['ignore', 'inherit', 'inherit'],
});
await sleep(3000);

const results = {};
try {
  for (const id of ids) {
    const t0 = Date.now();
    const res = await fetch(`${BASE}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seed: 42, state: design.designMeta.states[id], scenario: PRESET[design.nodes[id].stage], backfillMinutes: 14, leadMinutes: 10, runId: `audit-${id}` }),
      signal: AbortSignal.timeout(300_000),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`run ${id}: ${JSON.stringify(body)}`);
    const run = body.runId;
    const fromMs = Date.parse(body.startedAt);
    console.error(`${id}: run ${run} backfilled in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    await sleep(45_000); // collector batch, Prometheus OTLP ingestion, Loki and Tempo flush

    const out = { run, startedAt: body.startedAt, prometheus: [], loki: {}, tempo: {} };
    for (const p of panels) {
      const expr = p.expr.replaceAll('$run', run).replaceAll('$__rate_interval', '1m');
      try {
        const r = await prom(expr);
        out.prometheus.push({ dashboard: p.dashboard, title: p.title, legend: p.legend, series: r.length, by: r.slice(0, 12).map((s) => [p.legend?.replace(/\{\{(\w+)\}\}/g, (_, k) => s.metric[k] ?? '') ?? '', s.value]) });
      } catch (e) {
        out.prometheus.push({ dashboard: p.dashboard, title: p.title, legend: p.legend, error: String(e.message).slice(0, 200) });
      }
    }
    const L = (svc, filter) => `{service_name="${svc}"} | lab_run_id="${run}"${filter}`;
    const logQueries = {
      'pool acquire timeout': L('shop-api', ' |= "Timed out acquiring connection"'),
      'too many clients': L('postgres', ' |= "too many clients"'),
      'lock still waiting': L('postgres', ' |= "still waiting for ShareLock"'),
      'seq scan plan': L('postgres', ' |= "Seq Scan on reservations"'),
      'statement timeout': L('postgres', ' |= "statement timeout"'),
      'GC pressure': L('shop-api', ' |= "GC pressure"'),
      '429': L('shop-api', ' |= " 429 "'),
      'payment timed out': L('shop-api', ' |= "payment authorization timed out"'),
      'circuit breaker': L('shop-api', ' |= "circuit breaker"'),
      'ingress: no ready endpoints': L('shop-api', ' |= "no ready endpoints"'),
      OOMKilled: L('k8s-events', ' | k8s_event_reason="OOMKilled"'),
      RollingRestart: L('k8s-events', ' | k8s_event_reason="RollingRestart"'),
    };
    for (const [k, q] of Object.entries(logQueries)) {
      try {
        const lines = await loki(q, fromMs);
        out.loki[k] = { count: lines.length, example: lines[0]?.slice(0, 160) };
      } catch (e) {
        out.loki[k] = { error: String(e.message).slice(0, 200) };
      }
    }
    const R = `resource.lab.run_id = "${run}"`;
    const traceQueries = {
      'slow or failed': `{ resource.service.name = "shop-api" && ${R} && (status = error || duration > 1s) }`,
      'payment span > 4 s': `{ ${R} && kind = client && duration > 4s }`,
      'payment inside transaction': `{ ${R} && name = "POST /api/checkout" } > { name = "BEGIN" }`,
      'availability check span': `{ ${R} && name = "db.availability_check" }`,
      'pool.acquire > 0.5 s': `{ ${R} && name = "pool.acquire" && duration > 500ms }`,
      'SELECT reservations > 50 ms': `{ ${R} && name =~ "SELECT reservations.*" && duration > 50ms }`,
      'SELECT inventory (N+1)': `{ ${R} && name =~ "SELECT inventory.*" }`,
    };
    for (const [k, q] of Object.entries(traceQueries)) {
      try {
        out.tempo[k] = await tempo(q, fromMs);
      } catch (e) {
        out.tempo[k] = { error: String(e.message).slice(0, 200) };
      }
    }
    const failed = out.prometheus.filter((p) => p.error).length;
    console.error(`  ${out.prometheus.length} panel queries (${failed} failed); 5xx share ${out.prometheus.find((p) => p.title === 'Server error share (5xx)')?.by?.[0]?.[1]?.toFixed(3) ?? '-'}`);
    results[id] = out;
    writeFileSync(outFile, JSON.stringify(results, null, 1));
    await fetch(`${BASE}/stop`, { method: 'POST' }).catch(() => {});
  }
} finally {
  gen.kill();
}
console.error(`written ${outFile}`);
