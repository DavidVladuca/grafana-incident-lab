// simulateRequest(): one request through the pod, its DB pool, Postgres, the cache and the payment provider.
// Metrics, traces and logs are all built from the Rec it returns, so the three signals always agree.

import { CAL } from '../calibration.ts';
import type { Attrs } from '../emit/types.ts';
import type { Rng } from '../util/rng.ts';
import type { Pod } from './runtime.ts';
import type { Conditions, PodCond } from './resources.ts';
import type { RouteId } from './traffic.ts';

export type PaymentOutcome = 'authorized' | 'declined' | 'failed' | 'timeout' | 'unknown';

export interface Phase {
  k: 'acquire' | 'cache' | 'avail' | 'sql' | 'payment';
  /** Span name. */
  name: string;
  /** Start offset from the request start, ms. */
  s: number;
  d: number;
  /** Index of the parent phase, -1 for the request span. */
  parent: number;
  table?: string;
  op?: string;
  /** Number of identical statements folded into this phase (the legacy N+1 path). */
  n?: number;
  scan?: 'seq' | 'index';
  rows?: number;
  err?: string;
  /** Time spent waiting for a row lock inside this statement. */
  lockMs?: number;
  /** Span event name (for example circuit_open). */
  ev?: string;
  /** Payment: HTTP status of the provider response (0 when none), and which provider. */
  status?: number;
  server?: string;
  cacheResult?: 'hit' | 'miss';
  /** Time at the start of this statement spent waiting for a PgBouncer server connection. */
  pb?: number;
  attrs?: Attrs;
}

export interface Rec {
  seq: number;
  route: RouteId;
  pod: Pod;
  attempt: number;
  /** This is a retry of a checkout whose payment outcome was unknown. */
  afterAmbiguous: boolean;
  startMs: number;
  endMs: number;
  status: number;
  errorType?: string;
  phases: Phase[];
  /** Absolute intervals during which the request holds a Postgres connection. */
  conn: [number, number][];
  /** Absolute interval waiting for a pooled connection. */
  poolWait?: [number, number];
  /** Absolute interval idle inside an open transaction (payment call). */
  idleTx?: [number, number];
  lockWait?: [number, number];
  payment?: { outcome: PaymentOutcome; startMs: number; ms: number; server: string; status: number; err?: string };
  cache?: 'hit' | 'miss';
  /** The payment was authorised but the order could not be saved (or the reverse). */
  orphanCharge?: boolean;
  aborted: boolean;
  traced: boolean;
  retryable: boolean;
}

export const ROUTE_PATH: Record<RouteId, { method: string; route: string }> = {
  products: { method: 'GET', route: '/api/products' },
  availability: { method: 'GET', route: '/api/products/{id}/availability' },
  cart: { method: 'POST', route: '/api/cart' },
  checkout: { method: 'POST', route: '/api/checkout' },
};

let seqCounter = 0;
export const resetSeq = () => {
  seqCounter = 0;
};

export function simulateRequest(c: Conditions, pc: PodCond, route: RouteId, startMs: number, attempt: number, afterAmbiguous: boolean, rng: Rng): Rec {
  const cfg = pc.cfg;
  const sigma = CAL.db.sigma;
  const rtt = CAL.db.rttMs;
  const timeoutMs = cfg.sqlTimeoutSec * 1000;
  const rel = pc.pod.spec.release;
  const phases: Phase[] = [];
  const conn: [number, number][] = [];
  let t = 0;
  let status = route === 'checkout' ? 201 : 200;
  let errorType: string | undefined;
  let poolWait: Rec['poolWait'];
  let idleTx: Rec['idleTx'];
  let lockWait: Rec['lockWait'];
  const box: { payment?: Rec['payment'] } = {};
  let cacheResult: Rec['cache'];
  let orphanCharge = false;
  let failed = false;

  const fail = (st: number, type: string) => {
    failed = true;
    status = st;
    errorType = type;
  };

  /** Time the next statement spends waiting for a PgBouncer server connection (set at each pool acquire). */
  let pbDebt: { ms: number; timeout: boolean } | null = null;
  const takePb = (): { ms: number; timeout: boolean } => {
    const d = pbDebt ?? { ms: 0, timeout: false };
    pbDebt = null;
    return d;
  };

  const dbWait = () => c.db.detMs * (0.85 + 0.3 * rng.float()) + (c.db.stochMs > 0 ? rng.exp(c.db.stochMs) : 0);

  /** Run one statement of mean base cost `base` ms. Cancelled at the statement timeout. */
  const stmt = (name: string, op: string, table: string, base: number, extra: Partial<Phase> = {}, parent = -1, extraMs = 0): Phase => {
    const pb = takePb();
    let d = base * rng.lognormal(1, sigma) + dbWait() + rtt + extraMs + pb.ms;
    let err: string | undefined;
    if (pb.timeout) {
      d = c.pb.maxWaitMs;
      err = 'pooler_timeout';
    } else if (d > timeoutMs) {
      d = timeoutMs;
      err = 'statement_timeout';
    }
    const p: Phase = { k: 'sql', name, op, table, s: t, d, parent, err, pb: pb.timeout ? d : pb.ms, ...extra };
    phases.push(p);
    t += d;
    if (err) fail(err === 'pooler_timeout' ? 503 : 500, err);
    return p;
  };

  // ----- pod: event loop wait, GC stall, handler CPU
  const loop = pc.loop.detMs * (0.85 + 0.3 * rng.float()) + (pc.loop.stochMs > 0 ? rng.exp(pc.loop.stochMs) : 0);
  const gcStall = rng.chance(pc.gc.share) ? rng.float() * Math.max(5, pc.gc.pauseMs) : 0;
  t += loop + gcStall + CAL.cpu.msPerRequest[route] * rng.lognormal(1, 0.3);

  // ----- cache
  const cacheable = route === 'products' || route === 'availability' || route === 'checkout';
  let needDb = true;
  if (route === 'products' && rng.chance(CAL.traffic.catalogMemoryHit)) needDb = false;
  if (needDb && c.cache.enabled && cacheable) {
    const isHit = rng.chance(c.cache.hit);
    cacheResult = isHit ? 'hit' : 'miss';
    const d = rng.lognormal(c.cache.redisMs, CAL.cache.redisSigma);
    phases.push({ k: 'cache', name: 'GET', s: t, d, parent: -1, cacheResult, attrs: { 'cache.key_group': route === 'products' ? 'catalog' : 'availability' } });
    t += d;
    if (isHit && route !== 'checkout') needDb = false;
  }
  const availFromCache = route === 'checkout' && cacheResult === 'hit';

  // ----- pooled connection
  const acquire = (): boolean => {
    const pool = pc.pool;
    const s0 = t;
    let d: number;
    let err: string | undefined;
    const nowAbs = startMs + t;
    if (c.pg.downWindow && nowAbs >= c.pg.downWindow[0] && nowAbs < c.pg.downWindow[1]) {
      d = rng.range(CAL.pool.rejectMs[0], CAL.pool.rejectMs[1]);
      err = 'db_unavailable';
    } else if (rng.chance(pool.reject)) {
      d = rng.range(CAL.pool.rejectMs[0], CAL.pool.rejectMs[1]);
      err = 'too_many_clients';
    } else if (rng.chance(pool.abandon)) {
      d = pool.maxWaitMs;
      err = 'pool_timeout';
    } else {
      const w = pool.detMs * (0.85 + 0.3 * rng.float()) + (pool.stochMs > 0 ? rng.exp(pool.stochMs) : 0);
      d = Math.min(w, pool.maxWaitMs * 0.97);
    }
    phases.push({ k: 'acquire', name: 'pool.acquire', s: s0, d, parent: -1, err });
    t += d;
    const abs = startMs + s0;
    if (!poolWait) poolWait = [abs, abs + d];
    if (err) {
      fail(err === 'pool_timeout' || err === 'db_unavailable' ? 503 : 500, err);
      return false;
    }
    if (c.pb.enabled) {
      const w = c.pb.detMs * (0.85 + 0.3 * rng.float()) + (c.pb.stochMs > 0 ? rng.exp(c.pb.stochMs) : 0);
      pbDebt = rng.chance(c.pb.abandon) ? { ms: 0, timeout: true } : { ms: Math.min(w, c.pb.maxWaitMs * 0.97), timeout: false };
    }
    return true;
  };

  const availability = (): void => {
    const idx = phases.length;
    const s0 = t;
    phases.push({ k: 'avail', name: 'db.availability_check', s: s0, d: 0, parent: -1 });
    if (rel === 'legacy') {
      const n = rng.int(CAL.traffic.cartItems[0], CAL.traffic.cartItems[1]);
      const pb = takePb();
      let total = pb.ms;
      let err: string | undefined = pb.timeout ? 'pooler_timeout' : undefined;
      if (pb.timeout) total = c.pb.maxWaitMs;
      for (let i = 0; i < n && !err; i++) {
        const d = c.db.stmt.inventory * rng.lognormal(1, sigma) + dbWait() + rtt;
        total += d;
        if (total > timeoutMs) {
          err = 'statement_timeout';
          total = timeoutMs;
        }
      }
      phases.push({ k: 'sql', name: 'SELECT inventory', op: 'SELECT', table: 'inventory', n, s: t, d: total, parent: idx, scan: 'index', rows: n, err, pb: pb.timeout ? total : pb.ms });
      t += total;
      if (err) fail(err === 'pooler_timeout' ? 503 : 500, err);
    } else if (rel === 'legacy-patched') {
      stmt('SELECT inventory', 'SELECT', 'inventory', c.db.stmt.inventoryBatch, { scan: 'index', rows: CAL.db.rows.inventoryBatchSelect }, idx);
    } else if (c.db.indexPresent) {
      stmt('SELECT reservations', 'SELECT', 'reservations', c.db.stmt.indexScan, { scan: 'index', rows: CAL.db.rows.indexScanReservations }, idx);
    } else {
      stmt('SELECT reservations', 'SELECT', 'reservations', c.db.stmt.seqScan, { scan: 'seq', rows: CAL.db.rows.seqScanReservations }, idx);
    }
    phases[idx]!.d = t - s0;
    if (failed) phases[idx]!.err = errorType;
  };

  const holdConn = (from: number) => {
    conn.push([startMs + from, 0]);
  };
  const releaseConn = () => {
    const last = conn[conn.length - 1];
    if (last && last[1] === 0) last[1] = startMs + t;
  };

  if (route === 'products') {
    if (needDb && acquire()) {
      holdConn(t);
      stmt('SELECT products', 'SELECT', 'products', c.db.stmt.products, { scan: 'index', rows: CAL.db.rows.productsSelect });
      releaseConn();
    }
  } else if (route === 'availability') {
    if (needDb && acquire()) {
      holdConn(t);
      availability();
      releaseConn();
    }
  } else if (route === 'cart') {
    if (acquire()) {
      holdConn(t);
      stmt('INSERT cart_items', 'INSERT', 'cart_items', c.db.stmt.cartInsert);
      releaseConn();
    }
  } else {
    // ----- checkout
    const inside = cfg.paymentFlow === 'inside-transaction';
    if (acquire()) {
      holdConn(t);
      if (!availFromCache) availability();
      if (!failed) {
        stmt('BEGIN', 'BEGIN', 'inventory', c.db.stmt.begin);
        // Row lock on the SKU: wait for transactions that hold it.
        let lockMs = 0;
        const classes = c.locks.classes;
        const u = rng.float();
        let acc = 0;
        for (const cl of classes) {
          const m = c.locks.nActive * cl.q;
          const pHit = cl.share * (1 - Math.exp(-m));
          acc += pHit;
          if (u < acc) {
            lockMs = c.locks.holdMs * (rng.float() + rng.poisson(m));
            break;
          }
        }
        const lockStart = t;
        const upd = stmt('UPDATE inventory', 'UPDATE', 'inventory', c.db.stmt.updateInventory, { scan: 'index', rows: 1, lockMs }, -1, lockMs);
        if (lockMs > 0) lockWait = [startMs + lockStart, startMs + lockStart + Math.min(lockMs, upd.d)];
        if (!failed) {
          if (!inside) stmt('COMMIT', 'COMMIT', 'inventory', c.db.stmt.commit);
          if (!inside) releaseConn();
          const pay = callPayment();
          if (pay) {
            if (inside) idleTx = [startMs + pay.startOffset, startMs + pay.startOffset + pay.d];
            if (pay.skipped) {
              fail(503, 'circuit_open');
            } else if (pay.outcome === 'declined') {
              status = 402;
              failed = true;
            } else if (pay.outcome === 'failed') {
              fail(502, 'payment_error');
            } else if (pay.outcome === 'timeout') {
              fail(504, 'payment_timeout');
            }
          }
          if (inside) {
            if (failed) {
              stmt('ROLLBACK', 'ROLLBACK', 'inventory', c.db.stmt.rollback);
            } else {
              stmt('INSERT orders', 'INSERT', 'orders', c.db.stmt.insertOrder);
              if (!failed) stmt('COMMIT', 'COMMIT', 'orders', c.db.stmt.commit);
              else stmt('ROLLBACK', 'ROLLBACK', 'orders', c.db.stmt.rollback);
            }
            releaseConn();
          } else if (!failed) {
            // Second, short transaction confirms the order on a fresh connection.
            if (acquire()) {
              holdConn(t);
              stmt('BEGIN', 'BEGIN', 'orders', c.db.stmt.begin);
              if (!failed) stmt('UPDATE orders', 'UPDATE', 'orders', c.db.stmt.updateOrder);
              if (!failed) stmt('COMMIT', 'COMMIT', 'orders', c.db.stmt.commit);
              releaseConn();
            }
            if (failed && box.payment?.outcome === 'authorized') orphanCharge = true;
          }
        } else {
          stmt('ROLLBACK', 'ROLLBACK', 'inventory', c.db.stmt.rollback);
          releaseConn();
        }
      } else {
        releaseConn();
      }
    }
  }

  /** The payment call. Returns null when the checkout never reached it. */
  function callPayment(): { d: number; outcome: PaymentOutcome; skipped: boolean; startOffset: number } | null {
    const guarded = cfg.paymentGuard === 'timeout+breaker';
    const startOffset = t;
    const server = c.provider.address;
    if (guarded && (pc.breaker.state === 2 || (pc.breaker.state === 1 && !rng.chance(pc.breaker.probeFrac)))) {
      const d = 0.3;
      phases.push({ k: 'payment', name: 'POST', s: t, d, parent: -1, err: 'circuit_open', ev: 'circuit_open', server, status: 0 });
      t += d;
      return { d, outcome: 'failed', skipped: true, startOffset };
    }
    const p = CAL.payment.provider;
    const cond = c.provider.cond;
    const lat = cond.tailLatencyMs ? rng.range(cond.tailLatencyMs[0], cond.tailLatencyMs[1]) : Math.min(p.maxMs, Math.max(p.minMs, rng.lognormal(p.medianMs, p.sigma)));
    let d = lat;
    let outcome: PaymentOutcome = 'authorized';
    let httpStatus = 200;
    let err: string | undefined;
    if (rng.chance(Math.min(1, cond.errorRate + p.baseErrorRate))) {
      outcome = 'failed';
      httpStatus = rng.chance(0.5) ? 503 : 502;
      d = lat * p.errorLatencyFactor;
      err = String(httpStatus);
    } else if (rng.chance(p.declineRate)) {
      outcome = 'declined';
      httpStatus = 402;
      d = lat * 0.7;
    }
    if (guarded && d > CAL.payment.guardTimeoutMs) {
      d = CAL.payment.guardTimeoutMs;
      outcome = 'timeout';
      httpStatus = 0;
      err = 'timeout';
    }
    phases.push({ k: 'payment', name: 'POST', s: t, d, parent: -1, err, server, status: httpStatus });
    t += d;
    box.payment = { outcome, startMs: startMs + startOffset, ms: d, server, status: httpStatus, err };
    return { d, outcome, skipped: false, startOffset };
  }

  // Close any connection interval left open (defensive), then derive totals.
  releaseConn();
  const total = t + 0.2;
  const rec: Rec = {
    seq: seqCounter++,
    route,
    pod: pc.pod,
    attempt,
    afterAmbiguous,
    startMs,
    endMs: startMs + total,
    status,
    errorType,
    phases,
    conn,
    poolWait,
    idleTx,
    lockWait,
    payment: box.payment,
    cache: cacheResult,
    orphanCharge,
    aborted: false,
    traced: false,
    retryable: status >= 500,
  };
  return rec;
}

/** Cut every interval of a request at `atMs`. */
function truncate(rec: Rec, atMs: number, err: string): void {
  rec.endMs = atMs;
  const off = atMs - rec.startMs;
  rec.phases = rec.phases.filter((p) => p.s < off);
  for (const p of rec.phases) {
    if (p.s + p.d > off) {
      p.d = off - p.s;
      p.err = err;
    }
  }
  rec.conn = rec.conn.filter((iv) => iv[0] < atMs).map((iv) => [iv[0], Math.min(iv[1], atMs)]);
  if (rec.idleTx && rec.idleTx[0] >= atMs) rec.idleTx = undefined;
  else if (rec.idleTx) rec.idleTx = [rec.idleTx[0], Math.min(rec.idleTx[1], atMs)];
  if (rec.lockWait && rec.lockWait[0] >= atMs) rec.lockWait = undefined;
  else if (rec.lockWait) rec.lockWait = [rec.lockWait[0], Math.min(rec.lockWait[1], atMs)];
  if (rec.poolWait && rec.poolWait[0] >= atMs) rec.poolWait = undefined;
  else if (rec.poolWait) rec.poolWait = [rec.poolWait[0], Math.min(rec.poolWait[1], atMs)];
}

/** Cut a request short because its process ended at `atMs`. Everything after is lost. */
export function abortRec(rec: Rec, atMs: number): void {
  rec.aborted = true;
  rec.status = 0;
  rec.errorType = 'aborted';
  rec.retryable = true;
  truncate(rec, atMs, 'aborted');
  if (rec.payment) {
    if (rec.payment.startMs >= atMs) rec.payment = undefined;
    else if (rec.payment.startMs + rec.payment.ms > atMs) {
      // The call was in flight: the provider may or may not have charged.
      rec.payment = { ...rec.payment, ms: atMs - rec.payment.startMs, outcome: 'unknown', status: 0, err: 'aborted' };
    } else if (rec.payment.outcome === 'authorized') {
      rec.orphanCharge = true;
    }
  }
}

/** The database went away at `atMs` while this request held a connection: it fails with a 500, the process lives on. */
export function failRecDbLost(rec: Rec, atMs: number): void {
  truncate(rec, atMs, 'connection_lost');
  rec.status = 500;
  rec.errorType = 'db_connection_lost';
  rec.retryable = true;
  if (rec.payment && rec.payment.startMs < atMs && rec.payment.outcome === 'authorized') rec.orphanCharge = true;
}

/** A request turned away by the checkout rate limit. */
export function rateLimitedRec(pc: PodCond, route: RouteId, startMs: number, attempt: number, afterAmbiguous: boolean, rng: Rng): Rec {
  const loop = pc.loop.detMs * (0.85 + 0.3 * rng.float()) + (pc.loop.stochMs > 0 ? rng.exp(pc.loop.stochMs) : 0);
  const d = loop + CAL.admission.rejectMs * rng.lognormal(1, 0.3);
  return {
    seq: seqCounter++,
    route,
    pod: pc.pod,
    attempt,
    afterAmbiguous,
    startMs,
    endMs: startMs + d,
    status: 429,
    errorType: '429',
    phases: [],
    conn: [],
    aborted: false,
    traced: false,
    retryable: true,
  };
}
