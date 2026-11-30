import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, presetScenario, type Scenario, type SystemState } from '../../../src/sim/contract.ts';
import { counterDelta, histDelta, lastValues, logsOf, makeHarness, metric, spansOf } from './helpers.ts';

const SAFE: SystemState = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false, indexPresent: true };
const sec = (h: { now(): number }, back: number) => h.now() - back * 1000;
/** Incident 3 with every primary call slow: isolates a mechanism from the design's mix of slow and normal calls. */
const ALL_SLOW: Scenario = (() => {
  const s = presetScenario('incident-3')!;
  s.providers.primary.slowFraction = 1;
  return s;
})();

describe('cache and stampede', () => {
  it('hit ratio is high between expiries and collapses at the synchronised expiry', async () => {
    const h = makeHarness({ state: { ...SAFE, cache: 'naive-5min' }, scenario: 'incident-2' });
    await h.run(9);
    const hits = metric(h.sink, { name: 'redis.keyspace.hits' });
    const misses = metric(h.sink, { name: 'redis.keyspace.misses' });
    expect(hits.length).toBeGreaterThan(50);
    const ratios: number[] = [];
    for (let i = 1; i < hits.length; i++) {
      const dh = hits[i]!.value! - hits[i - 1]!.value!;
      const dm = misses[i]!.value! - misses[i - 1]!.value!;
      if (dh + dm > 100) ratios.push(dh / (dh + dm));
    }
    const sorted = [...ratios].sort((a, b) => a - b);
    expect(sorted[Math.floor(sorted.length / 2)]!).toBeGreaterThan(0.93);
    expect(sorted[0]!).toBeLessThan(0.75); // a refresh burst
    // All keys expire together: bursts of the whole key set, about every 5 minutes.
    const expired = metric(h.sink, { name: 'redis.keys.expired' });
    expect(expired.at(-1)!.value!).toBeGreaterThanOrEqual(2 * 12000);
    expect(expired.at(-1)!.value!).toBeLessThanOrEqual(3 * 12000);
    expect(metric(h.sink, { name: 'redis.db.keys' }).length).toBeGreaterThan(0);
    expect(metric(h.sink, { name: 'redis.memory.used' })[0]!.resource.service).toBe('redis');
    expect(logsOf(h.sink, 'redis', 'keys expired').length).toBeGreaterThanOrEqual(2);
  });

  it('a cache turned on starts cold, then warms up; the DB takes the miss storm', async () => {
    const h = makeHarness({ state: SAFE, scenario: 'incident-2' });
    await h.run(1);
    h.engine.applyState({ ...SAFE, cache: 'naive-5min' });
    await h.run(0.1);
    expect(metric(h.sink, { name: 'redis.keyspace.hits' })).toHaveLength(0); // the instance is still starting
    await h.run(1.5);
    const ratio = (from: number, to: number) => {
      const hh = counterDelta(h.sink, { name: 'redis.keyspace.hits' }, from, to);
      const mm = counterDelta(h.sink, { name: 'redis.keyspace.misses' }, from, to);
      return hh / (hh + mm);
    };
    const t = h.now();
    const early = ratio(t - 60_000, t - 30_000);
    await h.run(2.5);
    const late = ratio(h.now() - 60_000, h.now());
    expect(early).toBeLessThan(0.6);
    expect(late).toBeGreaterThan(0.9);
    expect(h.engine.topology.rt.infra.cache).toBe('naive-5min');
  });
});

describe('admission control and retries', () => {
  it('429s above the limit; admitted checkouts stay near it; failed requests retry', async () => {
    const h = makeHarness({ state: { ...SAFE, admissionRps: 50 }, scenario: 'incident-2' });
    await h.run(4);
    const to = h.now();
    const from = to - 120_000;
    const r429 = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout', 'http.response.status_code': 429 } }, from, to).count;
    const ok = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout', 'http.response.status_code': 201 } }, from, to).count;
    expect(r429 / 120).toBeGreaterThan(20);
    expect(ok / 120).toBeLessThan(58);
    expect(ok / 120).toBeGreaterThan(30);
    expect(h.engine.status().runtime.requests.retries).toBeGreaterThan(1000);
    // Retries show up in request logs of rejected calls.
    const retried = logsOf(h.sink, 'shop-api').filter((l) => l.attrs['http.response.status_code'] === 429 && Number(l.attrs['http.request.resend_count']) >= 1);
    expect(retried.length).toBeGreaterThan(0);
  });

  it('without back-off clients retry within a fraction of a second; with back-off they spread out', async () => {
    const delays = async (clientBackoff: boolean) => {
      const h = makeHarness({ state: { ...SAFE, admissionRps: 50, clientBackoff }, scenario: 'incident-2' });
      await h.run(1);
      const q = (h.engine as unknown as { retryQueue: { dueMs: number }[] }).retryQueue;
      const now = h.now();
      return q.map((r) => r.dueMs - now);
    };
    const immediate = await delays(false);
    const backoff = await delays(true);
    expect(immediate.length).toBeGreaterThan(100);
    expect(Math.max(...immediate)).toBeLessThan(1000);
    expect(backoff.length).toBeGreaterThan(50);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(backoff)).toBeGreaterThan(2 * mean(immediate));
  });
});

describe('PgBouncer', () => {
  it('lifts the connection ceiling (too many clients stop), with its own metrics', async () => {
    const state: SystemState = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false, replicas: 4 };
    const h = makeHarness({ state, scenario: 'incident-2' });
    await h.run(3);
    const before = counterDelta(h.sink, { name: 'postgresql.connection.rejected' }, h.now() - 120_000, h.now());
    expect(before).toBeGreaterThan(100);
    expect(Math.max(...lastValues(h.sink, { name: 'postgresql.backends' }, h.now()))).toBe(60);
    h.engine.applyState({ ...state, pgBouncer: true });
    await h.run(3);
    const after = counterDelta(h.sink, { name: 'postgresql.connection.rejected' }, h.now() - 90_000, h.now());
    expect(after).toBe(0);
    expect(Math.max(...lastValues(h.sink, { name: 'postgresql.backends' }, h.now()))).toBeLessThan(40);
    expect(metric(h.sink, { name: 'pgbouncer.servers', attrs: { state: 'active' } }).length).toBeGreaterThan(5);
    expect(metric(h.sink, { name: 'pgbouncer.clients' })[0]!.resource.service).toBe('pgbouncer');
  });

  it('does not help when the payment call sits inside the transaction: server connections stay pinned', async () => {
    const h = makeHarness({ state: { ...SAFE, pgBouncer: true }, scenario: 'incident-3' });
    await h.run(4);
    const servers = lastValues(h.sink, { name: 'pgbouncer.servers', attrs: { state: 'active' } }, h.now());
    expect(servers[0]!).toBeGreaterThanOrEqual(22); // all of the pooler's server connections are busy
    const waiting = lastValues(h.sink, { name: 'pgbouncer.clients', attrs: { state: 'waiting' } }, h.now());
    expect(waiting[0]!).toBeGreaterThan(0);
    const idle = lastValues(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }, h.now());
    expect(Math.max(...idle)).toBeGreaterThan(15);
  });
});

describe('infrastructure transitions', () => {
  it('index build loads Postgres for a minute or two, then scans switch from sequential to index', async () => {
    const state: SystemState = { ...SAFE, indexPresent: false };
    const h = makeHarness({ state, scenario: 'incident-2' });
    await h.run(2);
    const t0 = h.now();
    const seqBefore = counterDelta(h.sink, { name: 'postgresql.sequential_scans', attrs: { 'db.collection.name': 'reservations' } }, t0 - 60_000, t0) / 60;
    expect(seqBefore).toBeGreaterThan(300);
    const cpuBefore = lastValues(h.sink, { name: 'system.cpu.utilization' }, t0)[0]!;
    h.engine.applyState(SAFE);
    await h.run(0.7);
    const cpuDuring = lastValues(h.sink, { name: 'system.cpu.utilization' }, h.now())[0]!;
    expect(cpuDuring).toBeGreaterThan(cpuBefore);
    expect(Math.max(...metric(h.sink, { name: 'postgresql.index.build.progress' }).map((p) => p.value!))).toBeGreaterThan(0.2);
    await h.run(2);
    expect(logsOf(h.sink, 'postgres', 'CREATE INDEX CONCURRENTLY reservations_sku_status_idx completed')).toHaveLength(1);
    expect(h.engine.topology.rt.infra.indexPresent).toBe(true);
    // The progress gauge ends at done, not at the last value seen while building.
    expect(metric(h.sink, { name: 'postgresql.index.build.progress' }).at(-1)!.value).toBe(1);
    const t1 = h.now();
    const seqAfter = counterDelta(h.sink, { name: 'postgresql.sequential_scans', attrs: { 'db.collection.name': 'reservations' } }, t1 - 30_000, t1) / 30;
    expect(seqAfter).toBe(0);
    const idxAfter = counterDelta(h.sink, { name: 'postgresql.index.scans', attrs: { 'db.collection.name': 'reservations' } }, t1 - 30_000, t1) / 30;
    expect(idxAfter).toBeGreaterThan(300);
    const op = (from: number, to: number) => {
      const d = histDelta(h.sink, { name: 'db.client.operation.duration', attrs: { 'db.collection.name': 'reservations' } }, from, to);
      return d.sum / d.count;
    };
    expect(op(t1 - 30_000, t1)).toBeLessThan(op(t0 - 30_000, t0) / 4);
  });

  it('a Postgres restart is a short blip of connection errors, then the new limits apply and counters reset', async () => {
    const h = makeHarness({ state: SAFE, scenario: 'incident-2' });
    await h.run(2);
    const at = h.now();
    h.engine.applyState({ ...SAFE, postgresMaxConnections: 150 });
    await h.run(1);
    const errors = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'error.type': 'db_unavailable' } }, at, h.now()).count;
    const lost = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'error.type': 'db_connection_lost' } }, at, h.now()).count;
    expect(errors + lost).toBeGreaterThan(200);
    const backends = metric(h.sink, { name: 'postgresql.backends' }).filter((p) => p.timeMs > at + 2000 && p.timeMs < at + 10_000);
    expect(backends).toHaveLength(0); // the database emitted nothing while it was down
    await h.run(0.5);
    expect(lastValues(h.sink, { name: 'postgresql.connection.max' }, h.now())[0]).toBe(150);
    expect(new Set(metric(h.sink, { name: 'postgresql.commits' }).map((p) => p.startMs)).size).toBe(2); // counter reset
    expect(logsOf(h.sink, 'postgres', 'ready to accept connections').length).toBe(1);
    // Browsing stays up: most requests do not need the database.
    const ok = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.response.status_code': 200 } }, at, h.now()).count;
    expect(ok).toBeGreaterThan(errors);
  });
});

describe('payment mechanisms (incident 3)', () => {
  it('inside a transaction the pool pins on the payment; a short transaction does not', async () => {
    const inside = makeHarness({ state: SAFE, scenario: 'incident-3' });
    await inside.run(4);
    const short = makeHarness({ state: { ...SAFE, paymentFlow: 'short-transaction' }, scenario: 'incident-3' });
    await short.run(4);
    const idleTx = (h: typeof inside) => Math.max(...lastValues(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }, h.now()));
    expect(idleTx(inside)).toBeGreaterThan(20);
    expect(idleTx(short)).toBeLessThan(3);
    const poolWait = (h: typeof inside) => lastValues(h.sink, { name: 'db.client.connection.pending_requests' }, h.now()).reduce((a, b) => a + b, 0);
    expect(poolWait(inside)).toBeGreaterThan(50);
    expect(poolWait(short)).toBeLessThan(5);
  });

  it('with a quarter of provider calls slow (the design), the breaker stays closed and some checkouts fail', async () => {
    const h = makeHarness({ state: { ...SAFE, paymentGuard: 'timeout+breaker' }, scenario: 'incident-3' });
    await h.run(5);
    expect(Math.max(...metric(h.sink, { name: 'shop.payment.circuit_breaker.state' }).map((p) => p.value!))).toBeLessThan(2);
    const checkouts = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, sec(h, 120), h.now());
    const timedOut = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout', 'error.type': 'payment_timeout' } }, sec(h, 120), h.now());
    expect(timedOut.count / checkouts.count).toBeGreaterThan(0.04);
    expect(timedOut.count / checkouts.count).toBeLessThan(0.45);
  });

  it('timeout+breaker caps payment spans at 2 s and the breaker opens, fails fast and probes', async () => {
    const h = makeHarness({ state: { ...SAFE, paymentGuard: 'timeout+breaker' }, scenario: ALL_SLOW });
    await h.run(5);
    const posts = spansOf(h.sink, 'POST').filter((s) => s.kind === 'client');
    expect(posts.length).toBeGreaterThan(2);
    for (const s of posts) expect(s.endMs - s.startMs).toBeLessThanOrEqual(2000 + 1e-6);
    expect(Math.max(...metric(h.sink, { name: 'shop.payment.circuit_breaker.state' }).map((p) => p.value!))).toBe(2);
    expect(logsOf(h.sink, 'shop-api', 'circuit breaker opened for payments-primary.example').length).toBeGreaterThan(0);
    expect(logsOf(h.sink, 'shop-api', 'half-open').length).toBeGreaterThan(0);
    const fast = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'error.type': 'circuit_open' } }, 0, h.now()).count;
    expect(fast).toBeGreaterThan(50);
    // Traces of fast failures carry the event and no HTTP child.
    const open = spansOf(h.sink, 'POST /api/checkout').find((s) => s.events?.some((e) => e.name === 'circuit_open'))!;
    expect(open).toBeTruthy();
    expect(spansOf(h.sink).some((s) => s.traceId === open.traceId && s.name === 'POST' && s.kind === 'client')).toBe(false);
  });

  it('retries after ambiguous timeouts pile up reconciliation work without idempotency, and not with it', async () => {
    const base: SystemState = { ...SAFE, paymentGuard: 'timeout+breaker' };
    const a = makeHarness({ state: base, scenario: 'incident-3' });
    await a.run(6);
    const b = makeHarness({ state: { ...base, paymentIdempotency: true }, scenario: 'incident-3' });
    await b.run(6);
    const pending = (h: typeof a) => Math.max(...metric(h.sink, { name: 'shop.payment.reconciliation.pending' }).map((p) => p.value!));
    // Peak backlogs vary with the seed: the ratio runs from about 2.8 to 4.8. Without the keys' effect it would be 1.
    expect(pending(a)).toBeGreaterThan(2 * pending(b) + 5);
    expect(logsOf(b.sink, 'shop-api', 'idempotency key reused, skipping duplicate charge').length).toBeGreaterThan(0);
    expect(logsOf(a.sink, 'shop-api', 'idempotency key reused').length).toBe(0);
  });

  it('a longer SQL timeout lets blocked statements hold connections longer', async () => {
    const run = async (sqlTimeoutSec: number) => {
      const h = makeHarness({ state: { ...SAFE, sqlTimeoutSec }, scenario: ALL_SLOW });
      await h.run(5);
      const lock = histDelta(h.sink, { name: 'postgresql.lock.wait_time' }, 0, h.now());
      return { timeouts: counterDelta(h.sink, { name: 'postgresql.statement.timeouts' }, 0, h.now()), lockMean: lock.sum / Math.max(1, lock.count) };
    };
    const short = await run(2);
    const long = await run(15);
    expect(short.timeouts).toBeGreaterThan(long.timeouts);
    expect(long.lockMean).toBeGreaterThan(short.lockMean * 1.5);
  });

  it('the provider switch takes effect within a tick', async () => {
    const sec2 = makeHarness({ state: { ...SAFE, paymentGuard: 'timeout+breaker' }, scenario: 'incident-3' });
    await sec2.run(2);
    sec2.engine.applyState({ ...SAFE, paymentGuard: 'timeout+breaker', paymentProvider: 'secondary' });
    await sec2.run(3);
    const calls = (addr: string) => histDelta(sec2.sink, { name: 'http.client.request.duration', attrs: { 'server.address': addr } }, sec(sec2, 120), sec2.now()).count;
    expect(calls('payments-secondary.example')).toBeGreaterThan(50);
  });
});

describe('scheduled restarts', () => {
  it('every 5 minutes in-flight checkouts are abandoned: aborted traces with unfinished payment spans', async () => {
    const h = makeHarness({ state: { ...SAFE, restartEveryMin: 5 }, scenario: 'incident-3' });
    await h.run(11);
    expect(logsOf(h.sink, 'k8s-events', 'Rolling restart triggered by CronJob').length).toBe(2);
    const aborted = spansOf(h.sink, 'POST /api/checkout').filter((s) => s.attrs['error.type'] === 'aborted');
    expect(aborted.length).toBeGreaterThan(3);
    const withPayment = aborted.filter((root) => spansOf(h.sink).some((s) => s.traceId === root.traceId && s.name === 'POST' && s.kind === 'client' && s.error));
    expect(withPayment.length).toBeGreaterThan(0);
    const unknown = metric(h.sink, { name: 'shop.payment.attempts', attrs: { outcome: 'unknown' } });
    expect(unknown.length).toBeGreaterThan(0);
  });
});
