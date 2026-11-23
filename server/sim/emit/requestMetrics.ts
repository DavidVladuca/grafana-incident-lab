// Aggregates finished requests into metrics: the shop-api pod registry and the postgres registry.
// Every number here comes from the same Rec objects that traces and logs are built from.

import { ROUTE_PATH, type Phase, type Rec } from '../model/request.ts';
import type { MetricRegistry } from './registry.ts';

export const HTTP_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2.5, 4, 5, 6, 7.5, 10, 15];
export const DB_BOUNDS = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
export const QUERY_COUNT_BOUNDS = [1, 2, 3, 4, 5, 8, 10, 15, 20, 30];

export const DB_NAMESPACE = 'shop';

const INDEX_NAME: Record<string, string> = {
  reservations: 'reservations_sku_status_idx',
  inventory: 'inventory_sku_idx',
  products: 'products_pkey',
};

export interface TraceRef {
  traceId: string;
  spanId: string;
}

const isError = (rec: Rec) => rec.status >= 500 || rec.status === 429;

export function errorTypeOf(rec: Rec): string | undefined {
  if (rec.errorType) return rec.errorType;
  return undefined;
}

/** Record a finished (not aborted) request into the pod registry. */
export function recordPodRequest(reg: MetricRegistry, rec: Rec, trace: TraceRef | undefined): void {
  const { method, route } = ROUTE_PATH[rec.route];
  const durS = (rec.endMs - rec.startMs) / 1000;
  const attrs: Record<string, string | number> = { 'http.request.method': method, 'http.route': route, 'http.response.status_code': rec.status };
  if (isError(rec)) attrs['error.type'] = errorTypeOf(rec) ?? String(rec.status);
  reg.histogram('http.server.request.duration', 's', HTTP_BOUNDS, attrs, 'Duration of HTTP server requests').record(durS, trace ? { timeMs: rec.endMs, value: durS, traceId: trace.traceId, spanId: trace.spanId } : undefined);

  let queries = 0;
  for (const p of rec.phases) {
    if (p.k === 'sql') {
      const n = p.n ?? 1;
      queries += n;
      if (p.op === 'BEGIN' || p.op === 'COMMIT' || p.op === 'ROLLBACK') continue;
      const a: Record<string, string> = { 'db.system.name': 'postgresql', 'db.operation.name': p.op ?? 'SELECT', 'db.collection.name': p.table ?? '' };
      if (p.err) a['error.type'] = p.err;
      reg.histogram('db.client.operation.duration', 's', DB_BOUNDS, a, 'Duration of database client operations').recordN(p.d / n / 1000, n);
    } else if (p.k === 'acquire') {
      reg.histogram('db.client.connection.wait_time', 's', HTTP_BOUNDS, { 'db.client.connection.pool.name': 'main' }, 'Time to obtain a connection from the pool').record(p.d / 1000);
      if (p.err === 'pool_timeout') reg.counter('db.client.connection.timeouts', '{timeout}', { 'db.client.connection.pool.name': 'main' }, 'Pool acquire timeouts').add(1);
    } else if (p.k === 'cache') {
      reg.counter('shop.cache.requests', '{request}', { 'cache.result': p.cacheResult ?? 'miss', 'cache.key_group': String(p.attrs?.['cache.key_group'] ?? 'catalog') }, 'Cache lookups').add(1);
    } else if (p.k === 'payment' && !p.ev) {
      const ha: Record<string, string | number> = { 'http.request.method': 'POST', 'server.address': p.server ?? '' };
      if (p.status) ha['http.response.status_code'] = p.status;
      if (p.err) ha['error.type'] = p.err;
      reg.histogram('http.client.request.duration', 's', HTTP_BOUNDS, ha, 'Duration of outbound HTTP requests').record(p.d / 1000);
    }
  }
  if (rec.route === 'checkout' || queries > 0) {
    reg.histogram('shop.db.queries_per_request', '{query}', QUERY_COUNT_BOUNDS, { 'http.route': route }, 'Database statements per request').record(queries);
  }
  if (rec.payment) {
    reg.counter('shop.payment.attempts', '{attempt}', { outcome: rec.payment.outcome, 'server.address': rec.payment.server }, 'Payment authorisation attempts').add(1);
  }
  if (rec.route === 'checkout' && rec.status === 201) reg.counter('shop.orders.placed', '{order}', {}, 'Orders placed').add(1);
}

/** An in-flight payment lost with its process still counts as an attempt of unknown outcome. */
export function recordAborted(reg: MetricRegistry, rec: Rec): void {
  if (rec.payment) reg.counter('shop.payment.attempts', '{attempt}', { outcome: rec.payment.outcome, 'server.address': rec.payment.server }, 'Payment authorisation attempts').add(1);
}

/** Record a finished request into the postgres registry. */
export function recordPgRequest(reg: MetricRegistry, rec: Rec): void {
  for (const p of rec.phases) {
    if (p.k === 'acquire' && p.err === 'too_many_clients') {
      reg.counter('postgresql.connection.rejected', '{connection}', { reason: 'too_many_clients' }, 'Connections refused because max_connections was reached').add(1);
      continue;
    }
    if (p.k !== 'sql') continue;
    const n = p.n ?? 1;
    const table = p.table ?? '';
    if (p.op === 'COMMIT') reg.counter('postgresql.commits', '1', { 'db.namespace': DB_NAMESPACE }, 'Transactions committed').add(1);
    else if (p.op === 'ROLLBACK') reg.counter('postgresql.rollbacks', '1', { 'db.namespace': DB_NAMESPACE }, 'Transactions rolled back').add(1);
    if (p.err === 'statement_timeout') reg.counter('postgresql.statement.timeouts', '{statement}', {}, 'Statements cancelled by statement_timeout').add(1);
    if (p.scan === 'seq') reg.counter('postgresql.sequential_scans', '{sequential_scan}', { 'db.namespace': DB_NAMESPACE, 'db.collection.name': table }, 'Sequential scans').add(n);
    else if (p.scan === 'index') reg.counter('postgresql.index.scans', '{scans}', { 'db.namespace': DB_NAMESPACE, 'db.collection.name': table, 'postgresql.index.name': INDEX_NAME[table] ?? `${table}_pkey` }, 'Index scans').add(n);
    if (p.rows && p.scan) reg.counter('postgresql.rows.scanned', '{row}', { 'db.namespace': DB_NAMESPACE, 'db.collection.name': table }, 'Rows read by scans').add(p.rows * n);
    if (p.op === 'INSERT' || p.op === 'UPDATE') reg.counter('postgresql.operations', '1', { operation: p.op === 'INSERT' ? 'ins' : 'upd', 'db.namespace': DB_NAMESPACE, 'db.collection.name': table }, 'Row operations').add(1);
    if (p.lockMs && p.lockMs > 0) reg.histogram('postgresql.lock.wait_time', 's', DB_BOUNDS.concat([30]), { 'db.collection.name': table }, 'Time spent waiting for row locks').record(Math.min(p.lockMs, p.d) / 1000);
  }
}

export function phaseAt(rec: Rec, t: number): Phase | undefined {
  const off = t - rec.startMs;
  // Time spent waiting for a PgBouncer server connection is not the database executing anything.
  for (const p of rec.phases) if (p.k === 'sql' && p.s + (p.pb ?? 0) <= off && off < p.s + p.d) return p;
  return undefined;
}
