// Per-tick resource model: pod CPU and GC, per-pod DB pools, PgBouncer, Postgres connections and CPU, row locks and
// the payment provider. Everything is derived from SystemState (via pod config and infra), Scenario and RuntimeState.
// Nothing here knows about design nodes or outcomes.

import type { PaymentProviderId, ProviderCondition, Scenario } from '../../../src/sim/contract.ts';
import { CAL } from '../calibration.ts';
import type { Pod, PodConfig, RuntimeState } from './runtime.ts';
import { stationStep } from './stations.ts';
import { ROUTES, type RouteId, type RouteRates } from './traffic.ts';

export interface PodInput {
  pod: Pod;
  /** Arrival rate at this pod per route (req/s), retries included, before admission control. */
  rates: RouteRates;
}

export interface SolveInput {
  pods: PodInput[];
  rt: RuntimeState;
  scenario: Scenario;
  provider: PaymentProviderId;
  /** Share of cacheable reads that hit the cache (0 when there is no cache). */
  cacheHit: number;
  /** Extra Postgres load in cores (index build). */
  extraDbCores: number;
  /** Postgres is restarting in this interval: every connection attempt fails. */
  pgDown: [number, number] | null;
  dtSec: number;
}

export interface PodCond {
  pod: Pod;
  cfg: PodConfig;
  rates: RouteRates;
  loop: { detMs: number; stochMs: number; rho: number };
  gc: { share: number; pauseMs: number };
  pool: { cap: number; busy: number; detMs: number; stochMs: number; abandon: number; reject: number; maxWaitMs: number; rho: number; pending: number };
  breaker: { state: 0 | 1 | 2; probeFrac: number };
  /** Share of arrivals that get past the pool (for load accounting). */
  admitted: number;
}

export interface StatementTimes {
  products: number;
  seqScan: number;
  indexScan: number;
  inventory: number;
  inventoryBatch: number;
  cartInsert: number;
  updateInventory: number;
  insertOrder: number;
  updateOrder: number;
  begin: number;
  commit: number;
  rollback: number;
}

export interface Conditions {
  pods: PodCond[];
  db: { detMs: number; stochMs: number; abandon: number; rho: number; cores: number; timeoutMs: number; stmt: StatementTimes; indexPresent: boolean };
  locks: { classes: { share: number; q: number }[]; nActive: number; holdMs: number };
  provider: { cond: ProviderCondition; address: string };
  cache: { enabled: boolean; hit: number; redisMs: number };
  /** PgBouncer: transaction pooling between the app pools and Postgres. */
  pb: { enabled: boolean; detMs: number; stochMs: number; abandon: number; maxWaitMs: number; busy: number; servers: number; rho: number; lambda: number };
  pg: { clientCap: number; wanted: number; scale: number; saturated: boolean; downWindow: [number, number] | null };
}

export const PROVIDER_ADDRESS: Record<PaymentProviderId, string> = {
  primary: 'payments-primary.example',
  secondary: 'payments-secondary.example',
};

/** Mean and failure probability of a payment call under the guard and breaker. */
export function paymentStats(cond: ProviderCondition, guarded: boolean, breaker: 0 | 1 | 2, probeFrac: number): { meanMs: number; failProb: number; skipProb: number } {
  const p = CAL.payment.provider;
  const T = CAL.payment.guardTimeoutMs;
  // Normal calls stay well under the guard's timeout; only the slow share can time out.
  let mean = Math.min(p.medianMs * Math.exp((p.sigma * p.sigma) / 2), p.maxMs);
  let timeoutProb = 0;
  if (cond.tailLatencyMs && cond.slowFraction > 0) {
    const [a, b] = cond.tailLatencyMs;
    let slowMean: number;
    let slowTimeout = 0;
    if (!guarded || b <= T) slowMean = (a + b) / 2;
    else if (a >= T) {
      slowMean = T;
      slowTimeout = 1;
    } else {
      const pOver = (b - T) / (b - a);
      slowMean = (1 - pOver) * ((a + T) / 2) + pOver * T;
      slowTimeout = pOver;
    }
    const f = cond.slowFraction;
    mean = f * slowMean + (1 - f) * mean;
    timeoutProb = f * slowTimeout;
  }
  const err = Math.min(1, cond.errorRate + p.baseErrorRate);
  mean = (1 - err) * mean + err * mean * p.errorLatencyFactor;
  let failProb = Math.min(1, err + timeoutProb * (1 - err));
  let skipProb = 0;
  if (guarded && breaker === 2) skipProb = 1;
  else if (guarded && breaker === 1) skipProb = 1 - probeFrac;
  mean *= 1 - skipProb;
  failProb = skipProb + (1 - skipProb) * failProb;
  return { meanMs: mean, failProb, skipProb };
}

const avgCartItems = () => (CAL.traffic.cartItems[0] + CAL.traffic.cartItems[1]) / 2;

export function statementTimes(): StatementTimes {
  const c = CAL.db.cpuMs;
  return {
    products: c.productsSelect,
    seqScan: c.seqScanReservations + CAL.db.seqScanIoMs,
    indexScan: c.indexScanReservations,
    inventory: c.inventorySelect,
    inventoryBatch: c.inventoryBatchSelect,
    cartInsert: c.cartInsert,
    updateInventory: c.updateInventory,
    insertOrder: c.insertOrder,
    updateOrder: c.updateOrder,
    begin: c.begin,
    commit: c.commit,
    rollback: c.rollback,
  };
}

interface PodEval {
  hold: Record<RouteId, number>;
  acq: number;
  conn: number;
  holdMean: number;
  cpuPerReq: Record<RouteId, number>;
  stmtPerReq: Record<RouteId, number>;
  connProb: Record<RouteId, number>;
  /** PgBouncer: server-connection acquisitions per request and server-hold ms per request. */
  pbAcq: Record<RouteId, number>;
  pbHold: Record<RouteId, number>;
  lockHoldMs: number;
  failP: number;
}

export function solve(inp: SolveInput): Conditions {
  const { pods, rt, scenario, dtSec } = inp;
  const infra = rt.infra;
  const st = statementTimes();
  const rtt = CAL.db.rttMs;
  const cacheOn = infra.cache === 'naive-5min';
  const hit = cacheOn ? inp.cacheHit : 0;
  const miss = 1 - hit;
  const cores = infra.dbSize === 'large' ? CAL.db.coresLarge : CAL.db.coresStandard;
  const cpu = CAL.db.cpuMs;
  const clientCap = Math.max(1, infra.postgresMaxConnections - CAL.pool.reservedConnections);
  const provCond = scenario.providers[inp.provider];
  const timeoutMs = Math.max(...pods.map((p) => p.pod.config.sqlTimeoutSec), 1) * 1000;
  const n = avgCartItems();
  const pbOn = infra.pgBouncer;
  const pbServers = Math.min(CAL.pgbouncer.poolSize, clientCap);

  let dbWait = rt.db.waitMs;
  let lockE = rt.db.lockWaitMs;
  let pbWait = pbOn ? rt.pb.waitMs : 0;
  let reject = new Map<Pod, number>();
  let evals = new Map<Pod, PodEval>();
  let poolRes = new Map<Pod, ReturnType<typeof stationStep>>();
  let dbRes = stationStep(rt.db.cpuQueue, 0, 1, cores, timeoutMs, dtSec);
  let pbRes = stationStep(rt.pb.queue, 0, 1, pbServers, CAL.pgbouncer.queryWaitTimeoutMs, dtSec);
  let pbLambda = 0;
  let lockN = 0;
  let lockHold = 0;
  let wantedTotal = 0;
  let scale = 1;

  for (let iter = 0; iter < 3; iter++) {
    const L = (x: number) => x + dbWait + rtt;
    let dbCores = 0;
    let stmtRate = 0;
    let cpuLoadMs = 0;
    lockN = 0;
    let lockHoldWeighted = 0;
    let lockRate = 0;
    wantedTotal = 0;
    const next = new Map<Pod, PodEval>();
    const nextPool = new Map<Pod, ReturnType<typeof stationStep>>();

    for (const { pod, rates } of pods) {
      const rel = pod.spec.release;
      const cfg = pod.config;
      const probeFrac = Math.min(1, CAL.payment.breaker.probesPerTick / Math.max(1e-9, rates.checkout * dtSec));
      const pay = paymentStats(provCond, cfg.paymentGuard === 'timeout+breaker', pod.breaker.state, probeFrac);
      const availLat = rel === 'legacy' ? n * L(st.inventory) : rel === 'legacy-patched' ? L(st.inventoryBatch) : infra.indexPresent ? L(st.indexScan) : L(st.seqScan);
      const availCpu = rel === 'legacy' ? n * cpu.inventorySelect : rel === 'legacy-patched' ? cpu.inventoryBatchSelect : infra.indexPresent ? cpu.indexScanReservations : cpu.seqScanReservations;
      const availStmts = rel === 'legacy' ? n : 1;
      const inside = cfg.paymentFlow === 'inside-transaction';
      const failP = pay.failProb;
      const memHit = CAL.traffic.catalogMemoryHit;

      const txnInside = L(st.begin) + L(st.updateInventory) + lockE + pay.meanMs + L(st.insertOrder) + L(st.commit);
      const txnShort = L(st.begin) + L(st.updateInventory) + L(st.commit);
      const txn2 = L(st.begin) + L(st.updateOrder) + L(st.commit);
      // Waiting for a PgBouncer server connection happens once per acquisition, with the pool connection held.
      const pbAcq: Record<RouteId, number> = { products: 1, availability: 1, cart: 1, checkout: inside ? miss + 1 : miss + 1 + (1 - failP) };
      const hold: Record<RouteId, number> = {
        products: L(st.products),
        availability: availLat,
        cart: L(st.cartInsert),
        checkout: miss * availLat + (inside ? txnInside : txnShort),
      };
      const pbHold: Record<RouteId, number> = { ...hold };
      if (!inside) pbHold.checkout = hold.checkout + (1 - failP) * txn2;
      const connProb: Record<RouteId, number> = { products: (1 - memHit) * miss, availability: miss, cart: 1, checkout: 1 };
      const cpuPerReq: Record<RouteId, number> = {
        products: (1 - memHit) * miss * cpu.productsSelect,
        availability: miss * availCpu,
        cart: cpu.cartInsert,
        checkout: miss * availCpu + cpu.begin + cpu.updateInventory + cpu.commit + (inside ? cpu.insertOrder : cpu.updateOrder + cpu.begin + cpu.commit),
      };
      const stmtPerReq: Record<RouteId, number> = {
        products: miss,
        availability: miss * availStmts,
        cart: 1,
        checkout: miss * availStmts + 4 + (inside ? 0 : 3),
      };
      let acq = 0;
      let conn = 0;
      for (const r of ROUTES) {
        const a = rates[r] * connProb[r];
        acq += a;
        conn += (a * (hold[r] + pbWait * pbAcq[r])) / 1000;
      }
      if (!inside) {
        const second = rates.checkout * (1 - failP);
        acq += second;
        conn += (second * (txn2 + pbWait)) / 1000;
      }
      const holdMean = acq > 0 ? (conn / acq) * 1000 : L(st.products);
      const lockHoldMs = inside ? L(st.updateInventory) + pay.meanMs + L(st.insertOrder) + L(st.commit) : L(st.updateInventory) + L(st.commit);

      const pr = stationStep(pod.queues.pool, acq, holdMean, cfg.poolPerReplica, CAL.pool.acquireTimeoutMs, dtSec);
      nextPool.set(pod, pr);
      next.set(pod, { hold, acq, conn, holdMean, cpuPerReq, stmtPerReq, connProb, pbAcq, pbHold, lockHoldMs, failP });
      // Open server connections wanted: with PgBouncer the pooler owns them, so the app pools do not count.
      if (!pbOn) wantedTotal += Math.min(cfg.poolPerReplica, Math.ceil(pr.busy * CAL.pool.idleFactor + CAL.pool.idleSlack));
    }

    // PgBouncer load is known once the pools have admitted their share.
    let pbBusyMs = 0;
    pbLambda = 0;
    for (const { pod, rates } of pods) {
      const pr = nextPool.get(pod)!;
      const e = next.get(pod)!;
      const admitted = Math.max(0, 1 - pr.abandonFrac);
      for (const r of ROUTES) {
        const a = rates[r] * e.connProb[r] * admitted;
        pbLambda += a * e.pbAcq[r];
        pbBusyMs += a * e.pbHold[r];
      }
    }
    if (pbOn) {
      const meanHold = pbLambda > 0 ? pbBusyMs / pbLambda : 1;
      pbRes = stationStep(rt.pb.queue, pbLambda, meanHold, pbServers, CAL.pgbouncer.queryWaitTimeoutMs, dtSec);
      pbWait = 0.5 * pbWait + 0.5 * (pbRes.detWaitMs + pbRes.stochWaitMs);
      wantedTotal = Math.min(pbServers, Math.ceil(pbRes.busy * CAL.pool.idleFactor + 2));
    }
    scale = wantedTotal > clientCap ? clientCap / wantedTotal : 1;

    const nextReject = new Map<Pod, number>();
    for (const { pod, rates } of pods) {
      const pr = nextPool.get(pod)!;
      const e = next.get(pod)!;
      const util = Math.min(1, pr.busy / Math.max(1, pod.config.poolPerReplica));
      const rej = scale < 1 ? (1 - scale) * CAL.pool.rejectAggression * Math.max(util, 0.25) : 0;
      nextReject.set(pod, rej);
      const admitted = (1 - pr.abandonFrac) * (1 - rej) * (1 - (pbOn ? pbRes.abandonFrac : 0));
      for (const r of ROUTES) {
        const a = rates[r] * e.connProb[r] * admitted;
        dbCores += (a * e.cpuPerReq[r]) / 1000;
        stmtRate += a * (e.stmtPerReq[r] / Math.max(e.connProb[r], 1e-9)) * (e.connProb[r] > 0 ? 1 : 0);
        cpuLoadMs += a * e.cpuPerReq[r];
      }
      const co = rates.checkout * admitted;
      lockN += (co * e.lockHoldMs) / 1000;
      lockHoldWeighted += co * e.lockHoldMs;
      lockRate += co;
    }
    reject = nextReject;
    evals = next;
    poolRes = nextPool;

    const bg = CAL.db.backgroundCores + inp.extraDbCores;
    const usable = Math.max(1, cores - bg);
    const meanCpuMs = stmtRate > 0 ? Math.max(0.05, cpuLoadMs / stmtRate) : 1;
    dbRes = stationStep(rt.db.cpuQueue, stmtRate, meanCpuMs, usable, timeoutMs, dtSec);
    const util = Math.min(1.5, (dbCores + bg) / cores);
    dbRes = { ...dbRes, rho: util };
    dbWait = 0.5 * dbWait + 0.5 * (dbRes.detWaitMs + dbRes.stochWaitMs);

    lockHold = lockRate > 0 ? lockHoldWeighted / lockRate : 0;
    const classes = CAL.locks.skuClasses.map((c) => ({ share: c.share, q: c.share / c.skus }));
    let e = 0;
    for (const c of classes) {
      const m = lockN * c.q;
      e += c.share * (1 - Math.exp(-m)) * lockHold * (0.5 + m);
    }
    lockE = 0.5 * lockE + 0.5 * e;
  }
  void evals;

  // Commit queue state and shared values for the next tick.
  rt.db.cpuQueue = dbRes.nextQueue;
  rt.db.waitMs = dbWait;
  rt.db.lockWaitMs = lockE;
  rt.db.cpuRho = dbRes.rho;
  rt.pb.queue = pbOn ? pbRes.nextQueue : 0;
  rt.pb.waitMs = pbOn ? pbWait : 0;

  const podConds: PodCond[] = pods.map(({ pod, rates }) => {
    const pr = poolRes.get(pod)!;
    const rej = reject.get(pod) ?? 0;
    pod.queues.pool = pr.nextQueue;
    const cpuMsPerReq = ROUTES.reduce((s, r) => s + rates[r] * CAL.cpu.msPerRequest[r], 0);
    const total = ROUTES.reduce((s, r) => s + rates[r], 0);
    const gcShare = pod.gc.share;
    const loopServers = Math.max(0.05, CAL.cpu.podCores * (1 - gcShare));
    const meanS = total > 0 ? cpuMsPerReq / total : 0.5;
    const lr = stationStep(pod.queues.loop, total, meanS, loopServers, 30_000, dtSec);
    pod.queues.loop = lr.nextQueue;
    const probeFrac = Math.min(1, CAL.payment.breaker.probesPerTick / Math.max(1e-9, rates.checkout * dtSec));
    return {
      pod,
      cfg: pod.config,
      rates,
      loop: { detMs: lr.detWaitMs, stochMs: lr.stochWaitMs, rho: lr.rho },
      gc: { share: gcShare, pauseMs: pod.gc.lastMajorPauseMs },
      pool: { cap: pod.config.poolPerReplica, busy: pr.busy, detMs: pr.detWaitMs, stochMs: pr.stochWaitMs, abandon: pr.abandonFrac, reject: rej, maxWaitMs: CAL.pool.acquireTimeoutMs, rho: pr.rho, pending: pr.nextQueue },
      breaker: { state: pod.breaker.state, probeFrac },
      admitted: (1 - pr.abandonFrac) * (1 - rej) * (1 - (pbOn ? pbRes.abandonFrac : 0)),
    };
  });

  const classes = CAL.locks.skuClasses.map((c) => ({ share: c.share, q: c.share / c.skus }));
  return {
    pods: podConds,
    db: { detMs: dbRes.detWaitMs, stochMs: dbRes.stochWaitMs, abandon: dbRes.abandonFrac, rho: dbRes.rho, cores, timeoutMs, stmt: st, indexPresent: infra.indexPresent },
    locks: { classes, nActive: lockN, holdMs: lockHold },
    provider: { cond: provCond, address: PROVIDER_ADDRESS[inp.provider] },
    cache: { enabled: cacheOn, hit, redisMs: CAL.cache.redisMedianMs },
    pb: { enabled: pbOn, detMs: pbOn ? pbRes.detWaitMs : 0, stochMs: pbOn ? pbRes.stochWaitMs : 0, abandon: pbOn ? pbRes.abandonFrac : 0, maxWaitMs: CAL.pgbouncer.queryWaitTimeoutMs, busy: pbRes.busy, servers: pbServers, rho: pbRes.rho, lambda: pbLambda },
    pg: { clientCap, wanted: wantedTotal, scale, saturated: scale < 1, downWindow: inp.pgDown },
  };
}
