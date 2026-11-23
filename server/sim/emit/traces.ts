// Builds the span tree of a sampled request from the same Rec that fed the metrics.

import { ROUTE_PATH, type Rec } from '../model/request.ts';
import type { IdGen } from '../util/ids.ts';
import type { Rng } from '../util/rng.ts';
import type { Attrs, ResourceDesc, SpanRecord } from './types.ts';

const QUERY_TEXT: Record<string, string> = {
  'SELECT reservations': 'SELECT sku, status, quantity FROM reservations WHERE sku = $1 AND status = $2',
  'SELECT inventory': 'SELECT quantity, reserved FROM inventory WHERE sku = $1',
  'SELECT products': 'SELECT id, name, price_cents FROM products WHERE active ORDER BY popularity DESC LIMIT $1',
  'INSERT cart_items': 'INSERT INTO cart_items (cart_id, sku, quantity) VALUES ($1, $2, $3)',
  'UPDATE inventory': 'UPDATE inventory SET reserved = reserved + $2 WHERE sku = $1 AND quantity - reserved >= $2',
  'INSERT orders': 'INSERT INTO orders (cart_id, total_cents, payment_ref) VALUES ($1, $2, $3)',
  'UPDATE orders': "UPDATE orders SET status = 'confirmed' WHERE id = $1",
  BEGIN: 'BEGIN',
  COMMIT: 'COMMIT',
  ROLLBACK: 'ROLLBACK',
};

export function queryText(name: string): string {
  return QUERY_TEXT[name] ?? name;
}

export function skuOf(rec: Rec): string {
  return `sku-${(Math.imul(rec.seq + 1, 2654435761) >>> 0) % 9000 + 1000}`;
}

export interface BuiltTrace {
  traceId: string;
  rootSpanId: string;
  spans: SpanRecord[];
  /** Span id of the first span of each phase index, for log correlation. */
  phaseSpanIds: Map<number, string>;
}

export function buildTrace(rec: Rec, resource: ResourceDesc, ids: IdGen, rng: Rng): BuiltTrace {
  const traceId = ids.traceId();
  const rootId = ids.spanId();
  const { method, route } = ROUTE_PATH[rec.route];
  const base = rec.startMs;
  const spans: SpanRecord[] = [];
  const phaseSpanIds = new Map<number, string>();
  const rootAttrs: Attrs = { 'http.request.method': method, 'http.route': route, 'url.path': rec.route === 'availability' ? `/api/products/${skuOf(rec)}/availability` : route, 'server.address': 'shop.wintergear.example', 'shop.sku': skuOf(rec) };
  if (rec.attempt > 1) rootAttrs['http.request.resend_count'] = rec.attempt - 1;
  if (!rec.aborted) rootAttrs['http.response.status_code'] = rec.status;
  const failed = rec.aborted || rec.status >= 500 || rec.status === 429;
  if (failed && rec.errorType) rootAttrs['error.type'] = rec.errorType;
  const root: SpanRecord = { resource, traceId, spanId: rootId, name: `${method} ${route}`, kind: 'server', startMs: base, endMs: rec.endMs, attrs: rootAttrs, error: failed, statusMessage: failed ? rec.errorType : undefined, events: [] };
  spans.push(root);

  const parentIds = new Map<number, string>();
  rec.phases.forEach((p, i) => {
    const parent = p.parent >= 0 ? (parentIds.get(p.parent) ?? rootId) : rootId;
    const start = base + p.s;
    const end = start + p.d;
    if (p.k === 'acquire') {
      const id = ids.spanId();
      phaseSpanIds.set(i, id);
      spans.push({ resource, traceId, spanId: id, parentSpanId: parent, name: 'pool.acquire', kind: 'internal', startMs: start, endMs: end, attrs: { 'db.client.connection.pool.name': 'main' }, error: !!p.err, statusMessage: p.err });
      if (p.err) spans[spans.length - 1]!.attrs['error.type'] = p.err;
    } else if (p.k === 'avail') {
      const id = ids.spanId();
      parentIds.set(i, id);
      phaseSpanIds.set(i, id);
      spans.push({ resource, traceId, spanId: id, parentSpanId: parent, name: 'db.availability_check', kind: 'internal', startMs: start, endMs: end, attrs: {}, error: !!p.err, statusMessage: p.err });
    } else if (p.k === 'cache') {
      const id = ids.spanId();
      phaseSpanIds.set(i, id);
      spans.push({ resource, traceId, spanId: id, parentSpanId: parent, name: 'GET', kind: 'client', startMs: start, endMs: end, attrs: { 'db.system.name': 'redis', 'db.operation.name': 'GET', 'cache.result': p.cacheResult ?? 'miss', 'cache.key_group': String(p.attrs?.['cache.key_group'] ?? 'catalog') } });
    } else if (p.k === 'payment') {
      if (p.ev) {
        root.events!.push({ timeMs: start, name: p.ev, attrs: { 'server.address': p.server ?? '' } });
        return;
      }
      const id = ids.spanId();
      phaseSpanIds.set(i, id);
      const attrs: Attrs = { 'http.request.method': 'POST', 'server.address': p.server ?? '', 'url.full': `https://${p.server}/v1/authorize` };
      if (p.status) attrs['http.response.status_code'] = p.status;
      if (p.err) attrs['error.type'] = p.err;
      spans.push({ resource, traceId, spanId: id, parentSpanId: parent, name: 'POST', kind: 'client', startMs: start, endMs: end, attrs, error: !!p.err && p.err !== '402', statusMessage: p.err });
    } else {
      const n = p.n ?? 1;
      const attrBase: Attrs = { 'db.system.name': 'postgresql', 'db.operation.name': p.op ?? 'SELECT', 'db.collection.name': p.table ?? '' };
      if (n > 1) {
        // Split the folded statements into individual short spans.
        const weights = Array.from({ length: n }, () => 0.6 + rng.float());
        const sum = weights.reduce((a, b) => a + b, 0);
        let cursor = start;
        for (let k = 0; k < n; k++) {
          const d = (p.d * weights[k]!) / sum;
          const id = ids.spanId();
          if (k === 0) phaseSpanIds.set(i, id);
          spans.push({ resource, traceId, spanId: id, parentSpanId: parent, name: p.name, kind: 'client', startMs: cursor, endMs: cursor + d, attrs: { ...attrBase, 'db.query.text': queryText(p.name) } });
          cursor += d;
        }
      } else {
        const id = ids.spanId();
        phaseSpanIds.set(i, id);
        const attrs: Attrs = { ...attrBase, 'db.query.text': queryText(p.name) };
        if (p.err) attrs['error.type'] = p.err;
        const span: SpanRecord = { resource, traceId, spanId: id, parentSpanId: parent, name: p.name, kind: 'client', startMs: start, endMs: end, attrs, error: !!p.err, statusMessage: p.err };
        if (p.lockMs && p.lockMs > 0) {
          const waited = Math.min(p.lockMs, p.d);
          span.events = [
            { timeMs: start, name: 'lock.wait.start', attrs: { 'db.collection.name': p.table ?? '' } },
            { timeMs: start + waited, name: p.err ? 'lock.wait.cancelled' : 'lock.acquired', attrs: { 'lock.wait_ms': Math.round(waited) } },
          ];
        }
        spans.push(span);
      }
    }
  });
  if (root.events!.length === 0) delete root.events;
  return { traceId, rootSpanId: rootId, spans, phaseSpanIds };
}
