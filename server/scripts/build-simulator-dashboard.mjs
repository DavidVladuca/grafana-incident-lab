// Generates server/observability/grafana/dashboards/internal/simulator.json (author-only dev dashboard).
// Run: node server/scripts/build-simulator-dashboard.mjs. The JSON is committed; edit panels here, not by hand.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'observability', 'grafana', 'dashboards', 'internal', 'simulator.json');
const prom = { type: 'prometheus', uid: 'prometheus' };
const loki = { type: 'loki', uid: 'loki' };
const tempo = { type: 'tempo', uid: 'tempo' };

let id = 1;
let y = 0;
const panels = [];

function row(title) {
  panels.push({ id: id++, type: 'row', title, collapsed: false, gridPos: { x: 0, y, w: 24, h: 1 }, panels: [] });
  y += 1;
}

/** Lay panels out left to right, `perRow` per row. */
function layout(list, perRow = 3, h = 8) {
  const w = Math.floor(24 / perRow);
  list.forEach((p, i) => {
    p.gridPos = { x: (i % perRow) * w, y: y + Math.floor(i / perRow) * h, w, h };
    p.id = id++;
    panels.push(p);
  });
  y += Math.ceil(list.length / perRow) * h;
}

const ts = (title, targets, { unit, min, max, desc, stack } = {}) => ({
  type: 'timeseries',
  title,
  description: desc,
  datasource: prom,
  fieldConfig: { defaults: { unit, min, max, custom: { lineWidth: 1, fillOpacity: stack ? 20 : 0, stacking: { mode: stack ? 'normal' : 'none' } } }, overrides: [] },
  options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
  targets: targets.map(([expr, legendFormat], i) => ({ refId: String.fromCharCode(65 + i), expr, legendFormat, datasource: prom })),
});

const logs = (title, expr, ds = loki) => ({
  type: 'logs',
  title,
  datasource: ds,
  options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true },
  targets: [{ refId: 'A', expr, datasource: ds }],
});

const stat = (title, expr, { unit, legend } = {}) => ({
  type: 'stat',
  title,
  datasource: prom,
  fieldConfig: { defaults: { unit }, overrides: [] },
  options: { colorMode: 'none', graphMode: 'area', textMode: 'value_and_name' },
  targets: [{ refId: 'A', expr, legendFormat: legend ?? '{{instance}}', datasource: prom }],
});

const J = 'job="wintergear/shop-api"';

// ---------------------------------------------------------------- Pods and memory
row('shop-api pods and memory');
layout([
  ts('Heap used vs limit', [[`v8js_memory_heap_used_bytes{${J}}`, '{{instance}} used'], [`v8js_memory_heap_limit_bytes{${J}}`, '{{instance}} limit']], { unit: 'bytes' }),
  ts('Container working set vs memory limit', [[`container_memory_working_set_bytes{${J}}`, '{{instance}} working set'], [`k8s_container_memory_limit_bytes{${J}}`, '{{instance}} limit']], { unit: 'bytes' }),
  ts('Container restarts', [[`k8s_container_restarts{${J}}`, '{{instance}}']], { desc: 'Counts per pod; drops back to 0 are new pods only, a container restart keeps the pod name.' }),
  ts('GC time (share of wall time)', [[`sum by (instance) (rate(v8js_gc_duration_seconds_sum{${J}}[1m]))`, '{{instance}}']], { unit: 'percentunit', max: 1 }),
  ts('Event-loop delay p99', [[`nodejs_eventloop_delay_p99_seconds{${J}}`, '{{instance}}']], { unit: 's' }),
  ts('Container CPU', [[`container_cpu_usage{${J}}`, '{{instance}}']], { unit: 'none' }),
]);

row('Deployment');
layout([
  ts('Desired vs available pods', [['k8s_deployment_desired{job="wintergear/shop-api"}', 'desired'], ['k8s_deployment_available{job="wintergear/shop-api"}', 'available']]),
  stat('Version per pod', `count by (instance, service_version) (v8js_memory_heap_used_bytes{${J}})`, { legend: '{{instance}} {{service_version}}' }),
  logs('Kubernetes events', '{service_name="k8s-events"}'),
]);

const dashboard = {
  uid: 'simulator',
  title: 'Simulator (authors)',
  tags: ['internal', 'simulator'],
  timezone: 'browser',
  schemaVersion: 39,
  version: 1,
  editable: false,
  time: { from: 'now-30m', to: 'now' },
  refresh: '10s',
  panels,
};
writeFileSync(out, JSON.stringify(dashboard, null, 2) + '\n');
console.log(`wrote ${out} (${panels.length} panels)`);
void tempo;
