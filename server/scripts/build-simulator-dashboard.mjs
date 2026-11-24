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

/** Scope every metric selector in an expression to the selected run ($run), so old runs do not clutter the panels. */
const METRIC = /(?<=^|[\s(/])((?:http_server|http_client|db_client|shop_|v8js_|nodejs_|container_|k8s_|postgresql_|system_cpu|redis_|pgbouncer_)[a-z0-9_]*)(\{[^}]*\})?/g;
const scope = (expr) =>
  expr.replace(METRIC, (_, name, sel) => (sel ? `${name}{lab_run_id="$run",${sel.slice(1)}` : `${name}{lab_run_id="$run"}`));

const ts = (title, targets, { unit, min, max, desc, stack } = {}) => ({
  type: 'timeseries',
  title,
  description: desc,
  datasource: prom,
  fieldConfig: { defaults: { unit, min, max, custom: { lineWidth: 1, fillOpacity: stack ? 20 : 0, stacking: { mode: stack ? 'normal' : 'none' } } }, overrides: [] },
  options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
  targets: targets.map(([expr, legendFormat], i) => ({ refId: String.fromCharCode(65 + i), expr: scope(expr), legendFormat, datasource: prom })),
});

const logs = (title, expr, ds = loki) => ({
  type: 'logs',
  title,
  datasource: ds,
  options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true },
  targets: [{ refId: 'A', expr: expr.replace('}', '} | lab_run_id="$run"'), datasource: ds }],
});

const stat = (title, expr, { unit, legend } = {}) => ({
  type: 'stat',
  title,
  datasource: prom,
  fieldConfig: { defaults: { unit }, overrides: [] },
  options: { colorMode: 'none', graphMode: 'area', textMode: 'value_and_name' },
  targets: [{ refId: 'A', expr: scope(expr), legendFormat: legend ?? '{{instance}}', datasource: prom }],
});

const J = 'job="wintergear/shop-api"';

const R = '$__rate_interval';
const hq = (q, metric, by = '', extra = '') => `histogram_quantile(${q}, sum by (le${by ? ', ' + by : ''}) (rate(${metric}_bucket{${J}${extra}}[${R}])))`;

// ---------------------------------------------------------------- Requests
row('HTTP requests (shop-api)');
layout([
  ts('Requests per second by route', [[`sum by (http_route) (rate(http_server_request_duration_seconds_count{${J}}[${R}]))`, '{{http_route}}']], { unit: 'reqps', stack: true }),
  ts('Responses per second by status', [[`sum by (http_response_status_code) (rate(http_server_request_duration_seconds_count{${J}}[${R}]))`, '{{http_response_status_code}}']], { unit: 'reqps', stack: true }),
  ts('5xx and 429 share of requests', [
    [`sum(rate(http_server_request_duration_seconds_count{${J},http_response_status_code=~"5.."}[${R}])) / sum(rate(http_server_request_duration_seconds_count{${J}}[${R}]))`, '5xx'],
    [`sum(rate(http_server_request_duration_seconds_count{${J},http_response_status_code="429"}[${R}])) / sum(rate(http_server_request_duration_seconds_count{${J}}[${R}]))`, '429'],
  ], { unit: 'percentunit' }),
  ts('Latency p50 / p95 / p99 (all routes)', [[hq(0.5, 'http_server_request_duration_seconds'), 'p50'], [hq(0.95, 'http_server_request_duration_seconds'), 'p95'], [hq(0.99, 'http_server_request_duration_seconds'), 'p99']], { unit: 's' }),
  ts('Checkout latency p50 / p95', [[hq(0.5, 'http_server_request_duration_seconds', '', ',http_route="/api/checkout"'), 'p50'], [hq(0.95, 'http_server_request_duration_seconds', '', ',http_route="/api/checkout"'), 'p95']], { unit: 's', desc: 'Exemplar dots link to traces.' }),
  ts('p95 by route', [[hq(0.95, 'http_server_request_duration_seconds', 'http_route'), '{{http_route}}']], { unit: 's' }),
  ts('Errors by type', [[`sum by (error_type) (rate(http_server_request_duration_seconds_count{${J},error_type!=""}[${R}]))`, '{{error_type}}']], { unit: 'reqps', stack: true }),
  ts('Requests in flight', [[`sum by (http_route) (http_server_active_requests{${J}})`, '{{http_route}}']]),
  ts('DB statements per request (p50, checkout)', [[hq(0.5, 'shop_db_queries_per_request', '', ',http_route="/api/checkout"'), 'p50'], [hq(0.95, 'shop_db_queries_per_request', '', ',http_route="/api/checkout"'), 'p95']]),
]);

row('Connection pools (shop-api)');
layout([
  ts('Pool connections in use vs size', [[`db_client_connection_count{${J},db_client_connection_state="used"}`, '{{instance}} used'], [`db_client_connection_max{${J}}`, '{{instance}} max']]),
  ts('Requests waiting for a connection', [[`db_client_connection_pending_requests{${J}}`, '{{instance}}']]),
  ts('Pool wait p95', [[hq(0.95, 'db_client_connection_wait_time_seconds'), 'p95']], { unit: 's' }),
  ts('Pool acquire timeouts per second', [[`sum by (instance) (rate(db_client_connection_timeouts_total{${J}}[${R}]))`, '{{instance}}']], { unit: 'ops' }),
  ts('DB operation p95 by table and operation', [[hq(0.95, 'db_client_operation_duration_seconds', 'db_collection_name, db_operation_name'), '{{db_operation_name}} {{db_collection_name}}']], { unit: 's' }),
  ts('DB operation errors per second', [[`sum by (error_type) (rate(db_client_operation_duration_seconds_count{${J},error_type!=""}[${R}]))`, '{{error_type}}']], { unit: 'ops' }),
], 3);

row('Payments');
layout([
  ts('Provider call p95 by provider', [[hq(0.95, 'http_client_request_duration_seconds', 'server_address'), '{{server_address}}']], { unit: 's' }),
  ts('Provider responses per second', [[`sum by (server_address, http_response_status_code, error_type) (rate(http_client_request_duration_seconds_count{${J}}[${R}]))`, '{{server_address}} {{http_response_status_code}} {{error_type}}']], { unit: 'reqps' }),
  ts('Payment attempts by outcome', [[`sum by (outcome) (rate(shop_payment_attempts_total{${J}}[${R}]))`, '{{outcome}}']], { unit: 'ops', stack: true }),
  ts('Orders placed per second', [[`sum(rate(shop_orders_placed_total{${J}}[${R}]))`, 'orders']], { unit: 'ops' }),
  ts('Circuit breaker state (0 closed, 1 half-open, 2 open)', [[`shop_payment_circuit_breaker_state{${J}}`, '{{instance}} {{server_address}}']]),
  ts('Payments awaiting reconciliation', [[`shop_payment_reconciliation_pending{${J}}`, 'pending']]),
], 3);

row('Cache (Redis) and PgBouncer');
layout([
  ts('Cache hit ratio', [[`sum(rate(redis_keyspace_hits_total[${R}])) / (sum(rate(redis_keyspace_hits_total[${R}])) + sum(rate(redis_keyspace_misses_total[${R}])))`, 'hit ratio']], { unit: 'percentunit', max: 1 }),
  ts('Keys expired per second, keys in db0', [[`sum(rate(redis_keys_expired_total[${R}]))`, 'expired/s'], [`redis_db_keys`, 'keys']]),
  ts('Redis memory, clients, commands/s', [[`redis_memory_used_bytes`, 'memory (bytes)'], [`redis_clients_connected`, 'clients'], [`redis_commands_per_second`, 'commands/s']]),
  ts('PgBouncer clients by state', [[`pgbouncer_clients`, '{{state}}']], { stack: true }),
  ts('PgBouncer server connections by state', [[`pgbouncer_servers`, '{{state}}']], { stack: true }),
  ts('Index build progress', [[`postgresql_index_build_progress_ratio`, '{{postgresql_index_name}}']], { unit: 'percentunit', max: 1 }),
], 3);

row('Postgres');
layout([
  ts('Backends vs max_connections', [[`postgresql_backends`, 'backends'], [`postgresql_connection_max`, 'max_connections']]),
  ts('Sessions by state', [[`postgresql_activity_count`, '{{postgresql_state}}']], { stack: true }),
  ts('Row-lock waits (sessions)', [[`postgresql_lock_waits`, '{{db_collection_name}}']]),
  ts('Lock wait time p95', [[`histogram_quantile(0.95, sum by (le) (rate(postgresql_lock_wait_time_seconds_bucket[${R}])))`, 'p95']], { unit: 's' }),
  ts('Sequential vs index scans per second', [[`sum by (db_collection_name) (rate(postgresql_sequential_scans_total[${R}]))`, 'seq {{db_collection_name}}'], [`sum by (db_collection_name) (rate(postgresql_index_scans_total[${R}]))`, 'index {{db_collection_name}}']], { unit: 'ops' }),
  ts('Rows scanned per second', [[`sum by (db_collection_name) (rate(postgresql_rows_scanned_total[${R}]))`, '{{db_collection_name}}']]),
  ts('Database CPU', [[`system_cpu_utilization_ratio{job="wintergear/postgres"}`, 'cpu']], { unit: 'percentunit', max: 1 }),
  ts('Commits / rollbacks per second', [[`sum(rate(postgresql_commits_total[${R}]))`, 'commits'], [`sum(rate(postgresql_rollbacks_total[${R}]))`, 'rollbacks']], { unit: 'ops' }),
  ts('Connections rejected, statement timeouts', [[`sum(rate(postgresql_connection_rejected_total[${R}]))`, 'rejected'], [`sum(rate(postgresql_statement_timeouts_total[${R}]))`, 'statement timeouts']], { unit: 'ops' }),
], 3);

row('Logs and traces');
layout([
  logs('shop-api logs', '{service_name="shop-api"} | http_response_status_code != "200" | http_response_status_code != "201"'),
  logs('postgres logs', '{service_name="postgres"}'),
], 2);
panels.push({
  id: id++,
  type: 'table',
  title: 'Recent checkout traces',
  datasource: tempo,
  gridPos: { x: 0, y, w: 24, h: 9 },
  targets: [{ refId: 'A', datasource: tempo, queryType: 'traceql', query: '{ resource.service.name = "shop-api" && resource.lab.run_id = "$run" && name = "POST /api/checkout" }', limit: 20, tableType: 'traces' }],
});
y += 9;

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
  templating: {
    list: [
      {
        name: 'run',
        label: 'Run',
        type: 'query',
        datasource: prom,
        query: { query: 'label_values(k8s_deployment_desired, lab_run_id)', refId: 'run' },
        definition: 'label_values(k8s_deployment_desired, lab_run_id)',
        refresh: 2,
        sort: 2,
        includeAll: false,
        multi: false,
      },
    ],
  },
  panels,
};
writeFileSync(out, JSON.stringify(dashboard, null, 2) + '\n');
console.log(`wrote ${out} (${panels.length} panels)`);
void tempo;
