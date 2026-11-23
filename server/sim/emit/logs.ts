// Request, application and Postgres logs for sampled requests. All carry trace and span ids of the matching request.

import { CAL } from '../calibration.ts';
import { ROUTE_PATH, type Rec } from '../model/request.ts';
import type { Rng } from '../util/rng.ts';
import { queryText, skuOf, type BuiltTrace } from './traces.ts';
import type { LogRecord, ResourceDesc } from './types.ts';

export const POSTGRES_SOURCE: ResourceDesc = { service: 'postgres', version: '16.4', instance: 'postgres-0', extra: { 'k8s.namespace.name': 'wintergear', 'k8s.pod.name': 'postgres-0', 'k8s.container.name': 'postgres' } };

const USER_AGENTS = ['WinterGear-iOS/6.12.0', 'WinterGear-Android/6.11.3', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', 'Mozilla/5.0 (Macintosh) Safari/605.1.15', 'Mozilla/5.0 (X11; Linux x86_64) Firefox/131.0'];

export interface AppLogContext {
  resource: ResourceDesc;
  trace: BuiltTrace;
  rng: Rng;
  /** Whole pool of the pod, for the acquire timeout message. */
  acquireTimeoutMs: number;
  sqlTimeoutSec: number;
  idempotency: boolean;
  guardTimeoutMs: number;
  indexName: string;
}

const INDEX_OF: Record<string, string> = { reservations: 'reservations_sku_status_idx', inventory: 'inventory_sku_idx', products: 'products_pkey' };

function pgTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', ' UTC');
}

export function buildRequestLogs(rec: Rec, ctx: AppLogContext): { app: LogRecord[]; pg: LogRecord[] } {
  const { resource, trace, rng } = ctx;
  const { method, route } = ROUTE_PATH[rec.route];
  const path = rec.route === 'availability' ? `/api/products/${skuOf(rec)}/availability` : route;
  const dur = Math.round(rec.endMs - rec.startMs);
  const app: LogRecord[] = [];
  const pg: LogRecord[] = [];
  const failed = rec.aborted || rec.status >= 500 || rec.status === 429;
  const queries = rec.phases.reduce((s, p) => s + (p.k === 'sql' ? (p.n ?? 1) : 0), 0);
  const attrs: Record<string, string | number> = {
    'http.request.method': method,
    'http.route': route,
    'url.path': path,
    'http.response.status_code': rec.status,
    'http.server.duration_ms': dur,
    'http.request.resend_count': rec.attempt - 1,
    'db.query_count': queries,
    'user_agent.original': USER_AGENTS[Math.floor(rng.float() * USER_AGENTS.length)]!,
  };
  if (failed && rec.errorType) attrs['error.type'] = rec.errorType;
  const sev = rec.status >= 500 || rec.aborted ? 'ERROR' : rec.status === 429 || rec.status === 402 ? 'WARN' : 'INFO';
  app.push({ resource, timeMs: rec.endMs, severity: sev, body: `${method} ${path} ${rec.aborted ? 'aborted' : rec.status} ${dur}ms`, attrs, traceId: trace.traceId, spanId: trace.rootSpanId });

  const at = (idx: number) => trace.phaseSpanIds.get(idx) ?? trace.rootSpanId;
  rec.phases.forEach((p, i) => {
    const endMs = rec.startMs + p.s + p.d;
    if (p.k === 'acquire' && p.err === 'pool_timeout') {
      app.push({ resource, timeMs: endMs, severity: 'ERROR', body: `Timed out acquiring connection from pool after ${Math.round(ctx.acquireTimeoutMs)}ms`, attrs: { 'db.client.connection.pool.name': 'main' }, traceId: trace.traceId, spanId: at(i) });
    } else if (p.k === 'acquire' && p.err === 'too_many_clients') {
      app.push({ resource, timeMs: endMs, severity: 'ERROR', body: 'Failed to open database connection: sorry, too many clients already', attrs: { 'db.response.status_code': '53300' }, traceId: trace.traceId, spanId: at(i) });
      pg.push({ resource: POSTGRES_SOURCE, timeMs: endMs, severity: 'FATAL', body: 'FATAL:  sorry, too many clients already', attrs: { 'postgresql.sqlstate': '53300' }, traceId: trace.traceId, spanId: at(i) });
    } else if (p.k === 'payment') {
      if (p.ev === 'circuit_open') {
        app.push({ resource, timeMs: endMs, severity: 'WARN', body: `circuit breaker open for ${p.server}, payment authorization rejected without calling the provider`, attrs: { 'server.address': p.server ?? '' }, traceId: trace.traceId, spanId: trace.rootSpanId });
      } else if (p.err === 'timeout') {
        app.push({ resource, timeMs: endMs, severity: 'ERROR', body: `payment authorization timed out after ${ctx.guardTimeoutMs}ms`, attrs: { 'server.address': p.server ?? '' }, traceId: trace.traceId, spanId: at(i) });
      } else if (p.err && p.status && p.status >= 500) {
        app.push({ resource, timeMs: endMs, severity: 'WARN', body: `provider returned ${p.status} for ${p.server}`, attrs: { 'server.address': p.server ?? '', 'http.response.status_code': p.status }, traceId: trace.traceId, spanId: at(i) });
      }
    } else if (p.k === 'sql') {
      const full = queryText(p.name);
      if (p.err === 'statement_timeout') {
        app.push({ resource, timeMs: endMs, severity: 'ERROR', body: `Query failed: canceling statement due to statement timeout (${p.name})`, attrs: { 'db.collection.name': p.table ?? '', 'db.response.status_code': '57014' }, traceId: trace.traceId, spanId: at(i) });
        pg.push({ resource: POSTGRES_SOURCE, timeMs: endMs, severity: 'ERROR', body: `ERROR:  canceling statement due to statement timeout\nSTATEMENT:  ${full}`, attrs: { 'postgresql.sqlstate': '57014' }, traceId: trace.traceId, spanId: at(i) });
      }
      if (p.lockMs && p.lockMs >= CAL.sampling.lockWaitLogMs) {
        const waited = Math.min(p.lockMs, p.d);
        const pid = 1000 + (rec.seq % 90000);
        pg.push({
          resource: POSTGRES_SOURCE,
          timeMs: rec.startMs + p.s + Math.min(waited, CAL.sampling.lockWaitLogMs),
          severity: 'WARN',
          body: `LOG:  process ${pid} still waiting for ShareLock on transaction ${41_000_000 + (rec.seq % 900000)} after ${(CAL.sampling.lockWaitLogMs + 0.114).toFixed(3)} ms\nDETAIL:  Process holding the lock: ${pid + 17}. Wait queue: ${pid}.\nCONTEXT:  while updating tuple in relation "inventory"\nSTATEMENT:  ${full}`,
          attrs: { 'postgresql.sqlstate': '00000' },
          traceId: trace.traceId,
          spanId: at(i),
        });
      }
      if (p.k === 'sql' && !p.err && p.op && p.table && p.op !== 'BEGIN' && p.op !== 'COMMIT' && p.op !== 'ROLLBACK') {
        const n = p.n ?? 1;
        const per = p.d / n;
        if (n > 1) {
          // Repeated individual statements of the same shape: the pattern a per-item query loop leaves behind.
          for (let k = 0; k < Math.min(n, 6); k++) {
            pg.push({ resource: POSTGRES_SOURCE, timeMs: rec.startMs + p.s + (p.d * (k + 1)) / n, severity: 'INFO', body: `LOG:  duration: ${per.toFixed(3)} ms  statement: ${full}`, attrs: { 'db.collection.name': p.table, 'postgresql.sqlstate': '00000' }, traceId: trace.traceId, spanId: at(i) });
          }
        } else if (p.d >= CAL.sampling.slowStatementMs) {
          const plan = p.scan === 'seq'
            ? `Seq Scan on ${p.table}  (cost=0.00..${(41_233 + (rec.seq % 700)).toFixed(2)} rows=${p.rows ?? 380000} width=24) (actual time=0.031..${(p.d * 0.9).toFixed(3)} rows=${rng.int(2, 9)} loops=1)\n  Filter: ((sku = $1) AND (status = $2))\n  Rows Removed by Filter: ${p.rows ?? 380000}`
            : `Index Scan using ${INDEX_OF[p.table] ?? ctx.indexName} on ${p.table}  (cost=0.43..8.45 rows=1 width=24) (actual time=0.021..${p.d.toFixed(3)} rows=${p.rows ?? 1} loops=1)`;
          pg.push({ resource: POSTGRES_SOURCE, timeMs: endMs, severity: 'WARN', body: `LOG:  duration: ${p.d.toFixed(3)} ms  plan:\nQuery Text: ${full}\n${plan}`, attrs: { 'db.collection.name': p.table, 'postgresql.sqlstate': '00000' }, traceId: trace.traceId, spanId: at(i) });
        }
      }
    }
  });
  if (rec.afterAmbiguous && ctx.idempotency && rec.route === 'checkout') {
    app.push({ resource, timeMs: rec.startMs + 1, severity: 'INFO', body: 'idempotency key reused, skipping duplicate charge', attrs: { 'shop.payment.idempotent_retry': true }, traceId: trace.traceId, spanId: trace.rootSpanId });
  }
  void pgTime;
  return { app, pg };
}

/**
 * Postgres server-side events that are logged whether or not the request was traced: refused connections,
 * cancelled statements and long lock waits. Returned with a kind so the caller can rate-limit each.
 */
export function buildPgEventLogs(rec: Rec): { kind: string; log: LogRecord }[] {
  const out: { kind: string; log: LogRecord }[] = [];
  rec.phases.forEach((p) => {
    const endMs = rec.startMs + p.s + p.d;
    if (p.k === 'acquire' && p.err === 'too_many_clients') {
      out.push({ kind: 'too_many_clients', log: { resource: POSTGRES_SOURCE, timeMs: endMs, severity: 'FATAL', body: 'FATAL:  sorry, too many clients already', attrs: { 'postgresql.sqlstate': '53300' } } });
    } else if (p.k === 'sql') {
      const full = queryText(p.name);
      if (p.err === 'statement_timeout') {
        out.push({ kind: 'statement_timeout', log: { resource: POSTGRES_SOURCE, timeMs: endMs, severity: 'ERROR', body: `ERROR:  canceling statement due to statement timeout\nSTATEMENT:  ${full}`, attrs: { 'postgresql.sqlstate': '57014' } } });
      }
      if (p.lockMs && p.lockMs >= CAL.sampling.lockWaitLogMs) {
        const pid = 1000 + (rec.seq % 90000);
        out.push({
          kind: 'lock_wait',
          log: {
            resource: POSTGRES_SOURCE,
            timeMs: rec.startMs + p.s + CAL.sampling.lockWaitLogMs,
            severity: 'WARN',
            body: `LOG:  process ${pid} still waiting for ShareLock on transaction ${41_000_000 + (rec.seq % 900000)} after ${(CAL.sampling.lockWaitLogMs + 0.114).toFixed(3)} ms\nDETAIL:  Process holding the lock: ${pid + 17}. Wait queue: ${pid}.\nCONTEXT:  while updating tuple in relation "inventory"\nSTATEMENT:  ${full}`,
            attrs: { 'postgresql.sqlstate': '00000' },
          },
        });
      }
    }
  });
  return out;
}
