// Generates the player dashboards (Grafana folder "WinterGear") into
// server/observability/grafana/dashboards/wintergear/*.json. Run: npm run dashboards:build. The JSON is committed;
// edit panels here, not by hand. test/lab/dashboards.test.ts lints the output.
//
// Rules (docs/plans/step-4-playable-lab.md): generic on-call dashboards, the same for every incident; every query is
// scoped to the run ($run: Prometheus lab_run_id, Loki `| lab_run_id`, Tempo resource.lab.run_id); data source UIDs
// prometheus, loki, tempo; only catalogue metrics; no title, description or legend names a fault, a cause or an action.
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'observability', 'grafana', 'dashboards', 'wintergear');
mkdirSync(outDir, { recursive: true });

const prom = { type: 'prometheus', uid: 'prometheus' };
const loki = { type: 'loki', uid: 'loki' };
const tempo = { type: 'tempo', uid: 'tempo' };

/** Scope every metric selector in an expression to the run. */
const METRIC = /(?<=^|[\s(/*+-])((?:http_server|http_client|db_client|shop_|v8js_|nodejs_|container_|k8s_|postgresql_|system_cpu|redis_|pgbouncer_)[a-z0-9_]*)(\{[^}]*\})?/g;
const scope = (expr) => expr.replace(METRIC, (_, name, sel) => (sel ? `${name}{lab_run_id="$run",${sel.slice(1)}` : `${name}{lab_run_id="$run"}`));

const R = '$__rate_interval';
const SHOP = 'job="wintergear/shop-api"';
const DUR = 'http_server_request_duration_seconds';
const hq = (q, metric, by = '', extra = '') => `histogram_quantile(${q}, sum by (le${by ? ', ' + by : ''}) (rate(${metric}_bucket{${SHOP}${extra}}[${R}])))`;

class Builder {
  constructor() {
    this.id = 1;
    this.y = 0;
    this.panels = [];
  }
  row(title, collapsed = false) {
    const row = { id: this.id++, type: 'row', title, collapsed, gridPos: { x: 0, y: this.y, w: 24, h: 1 }, panels: [] };
    this.panels.push(row);
    this.y += 1;
    this.currentRow = collapsed ? row : null;
  }
  /** Lay panels out left to right, `perRow` per row. */
  layout(list, perRow = 3, h = 8) {
    const w = Math.floor(24 / perRow);
    const target = this.currentRow ? this.currentRow.panels : this.panels;
    list.forEach((p, i) => {
      p.gridPos = { x: (i % perRow) * w, y: this.y + Math.floor(i / perRow) * h, w, h };
      p.id = this.id++;
      target.push(p);
    });
    this.y += Math.ceil(list.length / perRow) * h;
  }
}

const ts = (title, targets, { unit, min, max, desc, stack, exemplar } = {}) => ({
  type: 'timeseries',
  title,
  ...(desc ? { description: desc } : {}),
  datasource: prom,
  fieldConfig: { defaults: { unit, min, max, custom: { lineWidth: 1, fillOpacity: stack ? 20 : 0, stacking: { mode: stack ? 'normal' : 'none' } } }, overrides: [] },
  options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi' } },
  targets: targets.map(([expr, legendFormat], i) => ({ refId: String.fromCharCode(65 + i), expr: scope(expr), legendFormat, datasource: prom, ...(exemplar ? { exemplar: true } : {}) })),
});

const stat = (title, expr, { unit, legend, decimals, named } = {}) => ({
  type: 'stat',
  title,
  datasource: prom,
  fieldConfig: { defaults: { unit, decimals, color: { mode: 'fixed', fixedColor: 'blue' } }, overrides: [] },
  options: { colorMode: 'none', graphMode: named ? 'none' : 'area', textMode: named ? 'name' : 'value', reduceOptions: { calcs: ['lastNotNull'], values: false } },
  targets: [{ refId: 'A', expr: scope(expr), legendFormat: legend ?? '', datasource: prom, ...(named ? { instant: true, range: false } : {}) }],
});

const logs = (title, selector, filter = '') => ({
  type: 'logs',
  title,
  datasource: loki,
  options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true },
  targets: [{ refId: 'A', expr: `${selector} | lab_run_id="$run"${filter}`, datasource: loki }],
});

const traces = (title, traceql) => ({
  type: 'table',
  title,
  datasource: tempo,
  gridPos: undefined,
  targets: [{ refId: 'A', datasource: tempo, queryType: 'traceql', query: traceql, limit: 20, tableType: 'traces' }],
});

const annotations = {
  list: [
    { builtIn: 1, datasource: { type: 'grafana', uid: '-- Grafana --' }, enable: false, hide: true, iconColor: 'rgba(0, 211, 255, 1)', name: 'Annotations & Alerts', type: 'dashboard' },
    {
      name: 'Rollouts',
      datasource: loki,
      enable: true,
      iconColor: 'blue',
      target: { refId: 'Anno', expr: '{service_name="k8s-events"} | lab_run_id="$run" | k8s_event_reason=~"ScalingReplicaSet|ConfigRollout|RollingRestart"' },
    },
    {
      name: 'Container restarts',
      datasource: loki,
      enable: true,
      iconColor: 'red',
      target: { refId: 'Anno', expr: '{service_name="k8s-events"} | lab_run_id="$run" | k8s_event_reason=~"OOMKilled|BackOff"' },
    },
  ],
};

// The run variable is hidden and has one value: the run that was live at the end of the time range (the newest sample of
// a game run, r-…). A game moves to a new run whenever it skips ahead or opens an incident; refreshed with the time
// range, which a live dashboard does on every auto-refresh, so an open tab follows without a reload. The hidden `pin`
// variable narrows it to one run: the lab's review links set it, because a later run's history covers the same minutes.
const LIVE_RUN = 'query_result(topk(1, max by (lab_run_id) (timestamp(k8s_deployment_desired{lab_run_id=~"$pin"}))))';
const templating = {
  list: [
    { name: 'pin', type: 'textbox', hide: 2, query: 'r-.*', current: { text: 'r-.*', value: 'r-.*' } },
    {
      name: 'run',
      label: 'Run',
      type: 'query',
      hide: 2,
      datasource: prom,
      query: { query: LIVE_RUN, refId: 'run' },
      definition: LIVE_RUN,
      regex: '/lab_run_id="([^"]+)"/',
      refresh: 2,
      sort: 0,
      includeAll: false,
      multi: false,
    },
  ],
};

const navLinks = [{ type: 'dashboards', title: 'WinterGear', tags: ['wintergear'], asDropdown: false, includeVars: true, keepTime: true, icon: 'external link' }];

function write(uid, title, build) {
  const b = new Builder();
  build(b);
  const dashboard = {
    uid,
    title,
    tags: ['wintergear'],
    timezone: 'browser',
    schemaVersion: 39,
    version: 1,
    editable: false,
    graphTooltip: 1,
    time: { from: 'now-30m', to: 'now' },
    refresh: '10s',
    links: navLinks,
    annotations,
    templating,
    panels: b.panels,
  };
  writeFileSync(join(outDir, `${uid}.json`), JSON.stringify(dashboard, null, 2) + '\n');
  console.log(`wrote ${uid}.json (${b.panels.length} top-level panels)`);
}

const allShop = `{${SHOP}}`;
const checkout = ',http_route="/api/checkout"';
const share = (code) => `(sum(rate(${DUR}_count{${SHOP},http_response_status_code${code}}[${R}])) or vector(0)) / sum(rate(${DUR}_count{${SHOP}}[${R}]))`;

// ------------------------------------------------------------------------------------------------ overview (home)
write('wg-overview', 'WinterGear overview', (b) => {
  b.row('Right now');
  b.layout(
    [
      stat('Requests per second', `sum(rate(${DUR}_count${allShop}[1m]))`, { unit: 'reqps', decimals: 0 }),
      stat('Server error share (5xx)', share('=~"5.."').replace(R, '1m').replace(R, '1m'), { unit: 'percentunit', decimals: 1 }),
      stat('Throttled share (429)', share('="429"').replace(R, '1m').replace(R, '1m'), { unit: 'percentunit', decimals: 1 }),
      stat('Orders per minute', `sum(rate(shop_orders_placed_total{${SHOP}}[1m])) * 60`, { unit: 'none', decimals: 0 }),
    ],
    4,
    4,
  );
  b.row('Traffic and errors');
  b.layout([
    ts('Requests per second by route', [[`sum by (http_route) (rate(${DUR}_count${allShop}[${R}]))`, '{{http_route}}']], { unit: 'reqps', stack: true }),
    ts('Error and throttle share', [[share('=~"5.."'), '5xx'], [share('="429"'), '429']], { unit: 'percentunit', min: 0 }),
    ts('Latency p95 by route', [[hq(0.95, DUR, 'http_route'), '{{http_route}}']], { unit: 's', exemplar: true }),
    ts('Latency p99 by route', [[hq(0.99, DUR, 'http_route'), '{{http_route}}']], { unit: 's' }),
    ts('Orders placed per minute', [[`sum(rate(shop_orders_placed_total{${SHOP}}[${R}])) * 60`, 'orders per minute']], { unit: 'none', min: 0 }),
    ts('Payment outcomes per second', [[`sum by (outcome) (rate(shop_payment_attempts_total{${SHOP}}[${R}]))`, '{{outcome}}']], { unit: 'ops', stack: true }),
  ]);
});

// ------------------------------------------------------------------------------------------------ shop-api
write('wg-shop-api', 'shop-api', (b) => {
  b.row('Requests');
  b.layout([
    ts('Requests per second by route', [[`sum by (http_route) (rate(${DUR}_count${allShop}[${R}]))`, '{{http_route}}']], { unit: 'reqps', stack: true }),
    ts('Responses per second by status', [[`sum by (http_response_status_code) (rate(${DUR}_count${allShop}[${R}]))`, '{{http_response_status_code}}']], { unit: 'reqps', stack: true }),
    ts('Errors per second by type', [[`sum by (error_type) (rate(${DUR}_count{${SHOP},error_type!=""}[${R}]))`, '{{error_type}}']], { unit: 'reqps', stack: true }),
    ts('Latency p50 / p95 / p99', [[hq(0.5, DUR), 'p50'], [hq(0.95, DUR), 'p95'], [hq(0.99, DUR), 'p99']], { unit: 's', exemplar: true }),
    ts('Checkout latency p50 / p95', [[hq(0.5, DUR, '', checkout), 'p50'], [hq(0.95, DUR, '', checkout), 'p95']], { unit: 's', exemplar: true, desc: 'Dots on the lines are example requests; select one to open its trace.' }),
    ts('Requests in flight by route', [[`sum by (http_route) (http_server_active_requests{${SHOP}})`, '{{http_route}}']]),
  ]);
  b.row('Pods');
  b.layout([
    ts('Container restarts per pod', [[`k8s_container_restarts{${SHOP}}`, '{{instance}}']]),
    ts('Memory working set vs limit', [[`container_memory_working_set_bytes{${SHOP}}`, '{{instance}}'], [`max(k8s_container_memory_limit_bytes{${SHOP}})`, 'limit']], { unit: 'bytes' }),
    ts('Heap used vs limit', [[`v8js_memory_heap_used_bytes{${SHOP}}`, '{{instance}}'], [`max(v8js_memory_heap_limit_bytes{${SHOP}})`, 'limit']], { unit: 'bytes' }),
    ts('Garbage collection time (share of wall time)', [[`sum by (instance) (rate(v8js_gc_duration_seconds_sum{${SHOP}}[${R}]))`, '{{instance}}']], { unit: 'percentunit', min: 0 }),
    ts('CPU usage per pod', [[`container_cpu_usage{${SHOP}}`, '{{instance}}']], { unit: 'none', min: 0 }),
    ts('Event-loop delay p99', [[`nodejs_eventloop_delay_p99_seconds{${SHOP}}`, '{{instance}}']], { unit: 's', min: 0 }),
  ]);
  b.row('Database connections');
  b.layout([
    ts('Pool connections used vs size', [[`db_client_connection_count{${SHOP},db_client_connection_state="used"}`, '{{instance}}'], [`max(db_client_connection_max{${SHOP}})`, 'size per pod']]),
    ts('Requests waiting for a connection', [[`db_client_connection_pending_requests{${SHOP}}`, '{{instance}}']]),
    ts('Wait for a connection p95', [[hq(0.95, 'db_client_connection_wait_time_seconds'), 'p95']], { unit: 's', min: 0 }),
    ts('Connection wait timeouts per second', [[`sum by (instance) (rate(db_client_connection_timeouts_total{${SHOP}}[${R}]))`, '{{instance}}']], { unit: 'ops' }),
    ts('Queries per request p50 / p95 (checkout)', [[hq(0.5, 'shop_db_queries_per_request', '', checkout), 'p50'], [hq(0.95, 'shop_db_queries_per_request', '', checkout), 'p95']], { min: 0 }),
    ts('Database operation latency p95', [[hq(0.95, 'db_client_operation_duration_seconds', 'db_collection_name, db_operation_name'), '{{db_operation_name}} {{db_collection_name}}']], { unit: 's' }),
    ts('Database time by query', [[`sum by (db_operation_name, db_collection_name) (rate(db_client_operation_duration_seconds_sum{${SHOP}}[${R}]))`, '{{db_operation_name}} {{db_collection_name}}']], { unit: 's', min: 0, desc: 'Seconds the database spends on each query, per second: how often it runs times how long it takes.' }),
  ]);
  b.row('Payments and cache');
  b.layout([
    ts('Payment call latency p95 by provider', [[hq(0.95, 'http_client_request_duration_seconds', 'server_address'), '{{server_address}}']], { unit: 's' }),
    // Answered calls by status code; calls that got no answer by error type.
    ts('Payment call responses per second', [[`sum by (server_address, http_response_status_code) (rate(http_client_request_duration_seconds_count{${SHOP},http_response_status_code!=""}[${R}]))`, '{{server_address}} {{http_response_status_code}}'], [`sum by (server_address, error_type) (rate(http_client_request_duration_seconds_count{${SHOP},http_response_status_code=""}[${R}]))`, '{{server_address}} {{error_type}}']], { unit: 'reqps' }),
    ts('Circuit breaker state (0 closed, 1 half-open, 2 open)', [[`shop_payment_circuit_breaker_state{${SHOP}}`, '{{instance}} {{server_address}}']], { min: 0, max: 2 }),
    ts('Payments awaiting reconciliation', [[`max(shop_payment_reconciliation_pending{${SHOP}})`, 'pending']], { min: 0 }),
    ts('Cache hit ratio', [[`sum(rate(shop_cache_requests_total{${SHOP},cache_result="hit"}[${R}])) / sum(rate(shop_cache_requests_total{${SHOP}}[${R}]))`, 'hit ratio']], { unit: 'percentunit', min: 0, max: 1, desc: 'Only has data when a cache is in use.' }),
  ]);
  b.row('Logs and traces');
  b.layout(
    [
      logs('Errors and warnings', '{service_name="shop-api"}', ' | severity_text=~"WARN|ERROR"'),
      { ...traces('Slow or failed requests', '{ resource.service.name = "shop-api" && resource.lab.run_id = "$run" && (status = error || duration > 1s) }') },
    ],
    2,
    10,
  );
  // Listed apart: while many requests fail, the list above holds hardly any of the slow ones that got through.
  b.layout(
    [
      {
        ...traces('Slow successful requests (over 3 s)', '{ resource.service.name = "shop-api" && resource.lab.run_id = "$run" && kind = server && status != error && duration > 3s }'),
        description: 'Requests that took more than 3 seconds and still succeeded; select one to open its trace. Empty while there are none.',
      },
    ],
    1,
    10,
  );
});

// ------------------------------------------------------------------------------------------------ PostgreSQL
write('wg-postgres', 'PostgreSQL', (b) => {
  b.row('Connections');
  b.layout([
    ts('Backends vs maximum connections', [[`postgresql_backends`, 'backends'], [`postgresql_connection_max`, 'maximum']]),
    ts('Sessions by state', [[`postgresql_activity_count`, '{{postgresql_state}}']], { stack: true }),
    ts('Rejected connections per second', [[`sum(rate(postgresql_connection_rejected_total[${R}]))`, 'rejected']], { unit: 'ops', min: 0 }),
  ]);
  b.row('Locks and statements');
  b.layout([
    ts('Lock waits', [[`postgresql_lock_waits`, '{{db_collection_name}}']], { min: 0 }),
    ts('Lock wait time p95', [[`histogram_quantile(0.95, sum by (le) (rate(postgresql_lock_wait_time_seconds_bucket[${R}])))`, 'p95']], { unit: 's', min: 0 }),
    ts('Statement timeouts per second', [[`sum(rate(postgresql_statement_timeouts_total[${R}]))`, 'timeouts']], { unit: 'ops', min: 0 }),
    ts('Commits and rollbacks per second', [[`sum(rate(postgresql_commits_total[${R}]))`, 'commits'], [`sum(rate(postgresql_rollbacks_total[${R}]))`, 'rollbacks']], { unit: 'ops' }),
  ], 2);
  b.row('Scans and CPU');
  b.layout([
    ts('Sequential vs index scans per second', [[`sum by (db_collection_name) (rate(postgresql_sequential_scans_total[${R}]))`, 'sequential {{db_collection_name}}'], [`sum by (db_collection_name) (rate(postgresql_index_scans_total[${R}]))`, 'index {{db_collection_name}}']], { unit: 'ops' }),
    ts('Rows scanned per second', [[`sum by (db_collection_name) (rate(postgresql_rows_scanned_total[${R}]))`, '{{db_collection_name}}']], { min: 0 }),
    ts('Database CPU', [[`system_cpu_utilization_ratio{job="wintergear/postgres"}`, 'cpu']], { unit: 'percentunit', min: 0, max: 1 }),
    ts('Index build progress', [[`postgresql_index_build_progress_ratio`, '{{postgresql_index_name}}']], { unit: 'percentunit', min: 0, max: 1, desc: 'Has data from the start of an index build; 100% once it is done.' }),
  ], 2);
  b.row('PgBouncer and Redis (empty when not in use)', true);
  b.layout([
    ts('PgBouncer clients by state', [[`pgbouncer_clients`, '{{state}}']], { stack: true }),
    ts('PgBouncer server connections by state', [[`pgbouncer_servers`, '{{state}}']], { stack: true }),
    ts('Redis commands per second', [[`sum(rate(redis_commands_processed_total[${R}]))`, 'commands']], { unit: 'ops', min: 0 }),
    ts('Redis hits and misses per second', [[`sum(rate(redis_keyspace_hits_total[${R}]))`, 'hits'], [`sum(rate(redis_keyspace_misses_total[${R}]))`, 'misses']], { unit: 'ops' }),
    ts('Redis keys and expirations', [[`redis_db_keys`, 'keys'], [`sum(rate(redis_keys_expired_total[${R}]))`, 'expired per second']]),
    ts('Redis memory and clients', [[`redis_memory_used_bytes`, 'memory (bytes)'], [`redis_clients_connected`, 'clients']]),
  ]);
  b.row('Logs');
  b.layout([logs('PostgreSQL logs', '{service_name="postgres"}')], 1, 10);
});

// ------------------------------------------------------------------------------------------------ Kubernetes
write('wg-kubernetes', 'Kubernetes', (b) => {
  b.row('Deployment');
  b.layout(
    [
      ts('Pods desired vs available', [[`max(k8s_deployment_desired{${SHOP}})`, 'desired'], [`max(k8s_deployment_available{${SHOP}})`, 'available']], { min: 0 }),
      ts('Container restarts per pod', [[`k8s_container_restarts{${SHOP}}`, '{{instance}}']], { min: 0 }),
      stat('Version per pod', `count by (instance, service_version) (container_cpu_usage{${SHOP}})`, { legend: '{{service_version}} ({{instance}})', named: true }),
    ],
    3,
  );
  b.row('Resources per pod');
  b.layout(
    [
      ts('Memory working set vs limit', [[`container_memory_working_set_bytes{${SHOP}}`, '{{instance}}'], [`max(k8s_container_memory_limit_bytes{${SHOP}})`, 'limit']], { unit: 'bytes' }),
      ts('CPU usage', [[`container_cpu_usage{${SHOP}}`, '{{instance}}']], { unit: 'none', min: 0 }),
    ],
    2,
  );
  b.row('Events');
  b.layout([logs('Cluster events', '{service_name="k8s-events"}')], 1, 10);
});
