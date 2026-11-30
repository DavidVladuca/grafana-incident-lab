import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, type SystemState } from '../../../src/sim/contract.ts';
import { simulateRequest, type Rec } from '../model/request.ts';
import { sakasegawa, stationStep } from '../model/stations.ts';
import { Rng } from '../util/rng.ts';
import { THRESHOLDS } from './thresholds.ts';
import { counterDelta, histDelta, logsOf, makeHarness, metric, quantile, spansOf } from './helpers.ts';

const LEGACY: SystemState = { ...INITIAL_STATE, release: 'legacy', memoryLeak: false };
const NEW_SAFE: SystemState = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false };

describe('queueing stations', () => {
  it('waits grow sharply as utilisation approaches 1', () => {
    const w = (rho: number) => sakasegawa(rho, 20, 50);
    expect(w(0.3)).toBeLessThan(0.01);
    expect(w(0.9)).toBeGreaterThan(w(0.7) * 3);
    expect(w(0.99)).toBeGreaterThan(w(0.9) * 4);
  });

  it("obeys Little's law: busy servers = arrival rate x hold time", () => {
    const r = stationStep(0, 100, 50, 20, 2000, 5); // 100/s x 50 ms = 5 busy of 20
    expect(r.busy).toBeCloseTo(5, 6);
    expect(r.rho).toBeCloseTo(0.25, 6);
    expect(r.abandonFrac).toBeLessThan(0.001);
  });

  it('builds a queue above capacity, then gives up at the timeout and turns excess load into failures', () => {
    let q = 0;
    let last = stationStep(q, 400, 100, 20, 2000, 5); // capacity 200/s, offered 400/s
    for (let i = 0; i < 6; i++) {
      q = last.nextQueue;
      last = stationStep(q, 400, 100, 20, 2000, 5);
    }
    expect(last.nextQueue).toBeCloseTo((200 * 2000) / 1000, 6); // bounded by capacity x timeout
    expect(last.detWaitMs).toBeCloseTo(2000, -1);
    expect(last.abandonFrac).toBeCloseTo(0.5, 2); // half of the offered load cannot be served
    // ... and the queue drains once load drops.
    const drained = stationStep(last.nextQueue, 50, 100, 20, 2000, 5);
    expect(drained.nextQueue).toBeLessThan(last.nextQueue);
  });
});

describe('simulateRequest', () => {
  async function conditionsFor(state: SystemState, preset: 'baseline' | 'incident-2' | 'incident-3') {
    const h = makeHarness({ state, scenario: preset });
    await h.run(1);
    const c = h.engine.conditions!;
    return { c, pc: c.pods[0]!, h };
  }
  const draw = (c: any, pc: any, route: any, n: number, seed = 1): Rec[] => {
    const rng = new Rng(seed);
    return Array.from({ length: n }, (_, i) => simulateRequest(c, pc, route, 1_000_000 + i, 1, false, rng, i));
  };

  it('checkout inside a transaction holds one connection from BEGIN to COMMIT, payment included', async () => {
    const { c, pc } = await conditionsFor(LEGACY, 'baseline');
    const ok = draw(c, pc, 'checkout', 300).filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThan(250);
    for (const r of ok.slice(0, 50)) {
      const names = r.phases.filter((p) => p.k !== 'avail').map((p) => p.name);
      expect(names.filter((n) => n === 'pool.acquire' || n === 'BEGIN' || n === 'UPDATE inventory' || n === 'POST' || n === 'INSERT orders' || n === 'COMMIT')).toEqual(['pool.acquire', 'BEGIN', 'UPDATE inventory', 'POST', 'INSERT orders', 'COMMIT']);
      expect(r.conn).toHaveLength(1);
      const pay = r.payment!;
      expect(r.conn[0]![0]).toBeLessThanOrEqual(pay.startMs);
      expect(r.conn[0]![1]).toBeGreaterThanOrEqual(pay.startMs + pay.ms);
      expect(r.idleTx![1] - r.idleTx![0]).toBeCloseTo(pay.ms, 3);
    }
  });

  it('short transaction releases the connection before the payment call', async () => {
    const { c, pc } = await conditionsFor({ ...LEGACY, paymentFlow: 'short-transaction' }, 'baseline');
    const ok = draw(c, pc, 'checkout', 200).filter((r) => r.status === 201);
    for (const r of ok.slice(0, 50)) {
      expect(r.conn).toHaveLength(2);
      expect(r.conn[0]![1]).toBeLessThanOrEqual(r.payment!.startMs + 1e-3);
      expect(r.conn[1]![0]).toBeGreaterThanOrEqual(r.payment!.startMs + r.payment!.ms - 1e-3);
      expect(r.idleTx).toBeUndefined();
    }
  });

  it('legacy availability is N short statements, patched is one batched statement, new is one query on reservations', async () => {
    const legacy = await conditionsFor(LEGACY, 'baseline');
    const r = draw(legacy.c, legacy.pc, 'availability', 200).filter((x) => x.phases.some((p) => p.k === 'sql'));
    const ns = r.map((x) => x.phases.find((p) => p.k === 'sql')!.n!);
    expect(Math.min(...ns)).toBeGreaterThanOrEqual(3);
    expect(Math.max(...ns)).toBeLessThanOrEqual(15);
    expect(r[0]!.phases.find((p) => p.k === 'sql')!.table).toBe('inventory');

    const patched = await conditionsFor({ ...LEGACY, release: 'legacy-patched' }, 'baseline');
    const p = draw(patched.c, patched.pc, 'availability', 50).filter((x) => x.phases.some((q) => q.k === 'sql'));
    expect(p[0]!.phases.filter((q) => q.k === 'sql')).toHaveLength(1);
    expect(p[0]!.phases.find((q) => q.k === 'sql')!.n).toBeUndefined();

    const fresh = await conditionsFor(NEW_SAFE, 'baseline');
    const f = draw(fresh.c, fresh.pc, 'availability', 50).filter((x) => x.phases.some((q) => q.k === 'sql'));
    expect(f[0]!.phases.find((q) => q.k === 'sql')!.table).toBe('reservations');
    expect(f[0]!.phases.find((q) => q.k === 'sql')!.scan).toBe('seq');
    const indexed = await conditionsFor({ ...NEW_SAFE, indexPresent: true }, 'baseline');
    const i = draw(indexed.c, indexed.pc, 'availability', 50).filter((x) => x.phases.some((q) => q.k === 'sql'));
    expect(i[0]!.phases.find((q) => q.k === 'sql')!.scan).toBe('index');
    expect(i[0]!.phases.find((q) => q.k === 'sql')!.d).toBeLessThan(f[0]!.phases.find((q) => q.k === 'sql')!.d / 4);
  });

  it('a pool timeout ends in pool.acquire with no SQL spans; a rejected connection likewise', async () => {
    const { c, pc } = await conditionsFor(LEGACY, 'baseline');
    const timeout = draw(c, { ...pc, pool: { ...pc.pool, abandon: 1 } }, 'checkout', 20);
    for (const r of timeout) {
      expect(r.status).toBe(503);
      expect(r.errorType).toBe('pool_timeout');
      expect(r.phases.some((p) => p.k === 'sql')).toBe(false);
      expect(r.phases.find((p) => p.k === 'acquire')!.d).toBe(pc.pool.maxWaitMs);
      expect(r.conn).toHaveLength(0);
    }
    const rejected = draw(c, { ...pc, pool: { ...pc.pool, reject: 1 } }, 'cart', 20);
    for (const r of rejected) {
      expect(r.errorType).toBe('too_many_clients');
      expect(r.phases.some((p) => p.k === 'sql')).toBe(false);
      expect(r.endMs - r.startMs).toBeLessThan(100);
    }
  });

  it('cancels statements at the SQL timeout', async () => {
    const { c, pc } = await conditionsFor(NEW_SAFE, 'baseline');
    const slow = { ...c, db: { ...c.db, detMs: 5000 } };
    const r = draw(slow, pc, 'availability', 20).filter((x) => x.phases.some((p) => p.k === 'sql'));
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) {
      expect(x.errorType).toBe('statement_timeout');
      expect(x.phases.find((p) => p.k === 'sql')!.d).toBe(pc.cfg.sqlTimeoutSec * 1000);
    }
  });

  it('with the guard, no payment call exceeds 2 s; an open breaker fails fast with no HTTP span', async () => {
    const { c, pc } = await conditionsFor({ ...LEGACY, paymentGuard: 'timeout+breaker' }, 'incident-3');
    const open0 = { ...pc, pool: { ...pc.pool, abandon: 0, reject: 0, detMs: 0, stochMs: 0 }, breaker: { state: 0 as const, probeFrac: 1 } }; // reach the provider even though the pool is jammed in this scenario
    const calls = draw(c, open0, 'checkout', 200).filter((r) => r.payment);
    expect(calls.length).toBeGreaterThan(100);
    for (const r of calls) expect(r.payment!.ms).toBeLessThanOrEqual(2000 + 1e-6);
    // A quarter of the calls are slow (4-6 s): each of them is cut at 2 s.
    const cut = calls.filter((r) => r.payment!.outcome === 'timeout');
    expect(cut.length).toBeGreaterThan(calls.length * 0.15);
    expect(cut.length).toBeLessThan(calls.length * 0.35);
    for (const r of cut) expect(r.payment!.ms).toBeCloseTo(2000, 3);
    const open = draw(c, { ...open0, breaker: { state: 2, probeFrac: 0 } }, 'checkout', 50).filter((r) => r.status !== 503 || r.errorType === 'circuit_open');
    for (const r of open.filter((x) => x.errorType === 'circuit_open')) {
      expect(r.payment).toBeUndefined();
      expect(r.phases.some((p) => p.k === 'payment' && p.ev === 'circuit_open')).toBe(true);
      expect(r.phases.find((p) => p.k === 'payment')!.d).toBeLessThan(1); // no wait for the provider
    }
  });
});

describe('healthy baseline', () => {
  it('checkout p95 under 400 ms and 5xx rate under 0.5%', async () => {
    const h = makeHarness({ state: LEGACY, scenario: 'baseline' });
    await h.run(8);
    const to = h.now();
    const from = to - 6 * 60_000;
    const co = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, from, to);
    expect(quantile(co, 0.95)).toBeLessThan(THRESHOLDS.baselineCheckoutP95Sec);
    const all = histDelta(h.sink, { name: 'http.server.request.duration' }, from, to);
    let errors = 0;
    for (const code of [500, 502, 503, 504]) errors += histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.response.status_code': code } }, from, to).count;
    expect(errors / all.count).toBeLessThan(THRESHOLDS.baselineErrorRate);
    // About 400 req/s and about 20 checkouts/s at x1.
    expect(all.count / ((to - from) / 1000)).toBeGreaterThan(360);
    expect(all.count / ((to - from) / 1000)).toBeLessThan(470);
    expect(co.count / ((to - from) / 1000)).toBeGreaterThan(16);
    expect(co.count / ((to - from) / 1000)).toBeLessThan(26);
  });

  it('checkout traffic at x5 stays well above the 50 req/s admission limit', async () => {
    const h = makeHarness({ state: NEW_SAFE, scenario: 'incident-2' });
    await h.run(2);
    const to = h.now();
    const co = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, to - 60_000, to);
    expect(co.count / 60).toBeGreaterThan(THRESHOLDS.checkoutRpsAtX5Min);
  });
});

describe('one request function feeds metrics, traces and logs', () => {
  it('every exemplar and every request log points at a trace that exists, and span order matches', async () => {
    const h = makeHarness({ state: INITIAL_STATE, scenario: 'incident-1' });
    await h.run(3);
    const traceIds = new Set(spansOf(h.sink).map((s) => s.traceId));
    const exemplars = h.sink.metricPoints.flatMap((p) => p.hist?.exemplars ?? []);
    expect(exemplars.length).toBeGreaterThan(20);
    for (const e of exemplars) expect(traceIds.has(e.traceId)).toBe(true);
    const reqLogs = logsOf(h.sink, 'shop-api').filter((l) => /^(GET|POST) /.test(l.body));
    expect(reqLogs.length).toBeGreaterThan(50);
    for (const l of reqLogs) {
      expect(l.traceId).toBeTruthy();
      expect(traceIds.has(l.traceId!)).toBe(true);
    }
    // A checkout trace has its spans in the documented order and nested in time.
    const checkout = spansOf(h.sink, 'POST /api/checkout').find((s) => !s.error)!;
    const kids = spansOf(h.sink).filter((s) => s.traceId === checkout.traceId && s.parentSpanId !== undefined).sort((a, b) => a.startMs - b.startMs);
    const order = kids.map((s) => s.name).filter((n) => ['pool.acquire', 'BEGIN', 'UPDATE inventory', 'POST', 'INSERT orders', 'COMMIT'].includes(n));
    expect(order).toEqual(['pool.acquire', 'BEGIN', 'UPDATE inventory', 'POST', 'INSERT orders', 'COMMIT']);
    for (const k of kids) {
      expect(k.startMs).toBeGreaterThanOrEqual(checkout.startMs - 1e-6);
      expect(k.endMs).toBeLessThanOrEqual(checkout.endMs + 1e-6);
    }
  });

  it('metric counts match the number of orders, and payment attempts cover every checkout that reached the provider', async () => {
    const h = makeHarness({ state: LEGACY, scenario: 'baseline' });
    await h.run(4);
    const to = h.now();
    const orders = counterDelta(h.sink, { name: 'shop.orders.placed' }, 0, to);
    const created = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout', 'http.response.status_code': 201 } }, 0, to).count;
    expect(orders).toBe(created);
    const attempts = counterDelta(h.sink, { name: 'shop.payment.attempts' }, 0, to);
    const providerCalls = histDelta(h.sink, { name: 'http.client.request.duration' }, 0, to).count;
    expect(attempts).toBe(providerCalls);
    expect(metric(h.sink, { name: 'http.server.request.duration' }).every((p) => p.resource.service === 'shop-api')).toBe(true);
  });
});
