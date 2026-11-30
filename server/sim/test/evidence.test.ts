// One test per distinct `evidence` description in the design: the model is run on a virtual clock with the node's
// state from designMeta.states and its incident's scenario preset, then the emitted telemetry is checked for what
// the evidence text says the player should find. Direction and order of magnitude only; thresholds live in
// thresholds.ts. These tests (and the sim:state helper) are the only places that read the design file.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { presetScenario, type PresetName, type SystemState } from '../../../src/sim/contract.ts';
import { THRESHOLDS as T } from './thresholds.ts';
import { counterDelta, firstOomSec, heapRises, histDelta, lastValues, logsOf, makeHarness, metric, quantile, segmentsOf, spansOf, type Harness } from './helpers.ts';

const design = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8'));
const states: Record<string, SystemState> = design.designMeta.states;
const nodes: Record<string, { stage: number; evidence: string }> = design.nodes;
const PRESET_BY_STAGE: PresetName[] = ['incident-1', 'incident-2', 'incident-3'];

const groups = new Map<string, string[]>();
for (const [id, n] of Object.entries(nodes)) {
  if (n.stage > 2) continue;
  if (!groups.has(n.evidence)) groups.set(n.evidence, []);
  groups.get(n.evidence)!.push(id);
}

/** Incident 3 starts when the provider degrades: the system has run normally for a minute before that. */
const INCIDENT3_AT_SEC = 60;

async function runNode(id: string, minutes: number): Promise<Harness> {
  const stage = nodes[id]!.stage;
  if (stage < 2) {
    const h = makeHarness({ state: states[id]!, scenario: PRESET_BY_STAGE[stage]!, seed: `evidence-${id}` });
    await h.run(minutes);
    return h;
  }
  const h = makeHarness({ state: states[id]!, scenario: 'baseline', seed: `evidence-${id}` });
  await h.run(INCIDENT3_AT_SEC / 60);
  h.engine.applyScenario(presetScenario('incident-3')!);
  await h.run(minutes - INCIDENT3_AT_SEC / 60);
  return h;
}

const win = (h: Harness, sec: number) => [h.now() - sec * 1000, h.now()] as const;
const rate = (h: Harness, name: string, attrs: Record<string, string | number> = {}, sec = 60) => counterDelta(h.sink, { name, attrs }, ...win(h, sec)) / sec;
const histMean = (h: Harness, name: string, attrs: Record<string, string | number>, sec = 60) => {
  const d = histDelta(h.sink, { name, attrs }, ...win(h, sec));
  return d.count ? d.sum / d.count : NaN;
};
const maxOf = (h: Harness, name: string, attrs: Record<string, string | number> = {}, fromSec = 0) => Math.max(...metric(h.sink, { name, attrs }).filter((p) => p.timeMs > h.engine.startMs + fromSec * 1000).map((p) => p.value!));

// ------------------------------------------------------------------ reusable evidence statements

/** Incident 3: the payment call sits inside the transaction, and the pool and locks suffer. */
function convoy(h: Harness): void {
  // Traces: BEGIN -> UPDATE inventory -> payment span of 4-6 s nested inside the transaction -> COMMIT.
  let found = 0;
  for (const root of spansOf(h.sink, 'POST /api/checkout').filter((s) => !s.error)) {
    const kids = spansOf(h.sink).filter((s) => s.traceId === root.traceId && s.parentSpanId === root.spanId);
    const pay = kids.find((s) => s.name === 'POST' && s.kind === 'client');
    const begin = kids.find((s) => s.name === 'BEGIN');
    const commit = kids.find((s) => s.name === 'COMMIT');
    if (!pay || !begin || !commit) continue;
    const dur = (pay.endMs - pay.startMs) / 1000;
    if (dur < T.providerTailSec[0] * 0.97 || dur > T.providerTailSec[1] * 1.03) continue;
    expect(begin.endMs).toBeLessThanOrEqual(pay.startMs + 1e-3);
    expect(pay.endMs).toBeLessThanOrEqual(commit.startMs + 1e-3);
    expect(kids.find((s) => s.name === 'UPDATE inventory')!.endMs).toBeLessThanOrEqual(pay.startMs + 1e-3);
    found++;
  }
  expect(found).toBeGreaterThan(0);
  // Metrics: idle-in-transaction connections climb, the pool is pegged at its cap, DB CPU stays modest.
  const idle = metric(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }).map((p) => p.value!);
  expect(Math.max(...idle)).toBeGreaterThan(T.idleInTxMin);
  const before = metric(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }).filter((p) => p.timeMs <= h.engine.startMs + INCIDENT3_AT_SEC * 1000).map((p) => p.value!);
  expect(Math.max(...idle)).toBeGreaterThan(Math.max(...before) + 10);
  // Every container that has been up for a while in the last two minutes has its pool pegged at the cap.
  const since = h.now() - 120_000;
  let checked = 0;
  for (const seg of segmentsOf(h.sink, { name: 'db.client.connection.count', attrs: { 'db.client.connection.state': 'used' } })) {
    const recent = seg.filter((p) => p.timeMs > since);
    if (recent.length < 6) continue;
    const cap = metric(h.sink, { name: 'db.client.connection.max', instance: seg[0]!.resource.instance }).at(-1)!.value!;
    expect(Math.max(...recent.map((p) => p.value!))).toBeGreaterThanOrEqual(cap - 0.001);
    checked++;
  }
  expect(checked).toBeGreaterThan(0);
  expect(Math.max(...metric(h.sink, { name: 'system.cpu.utilization' }).filter((p) => p.timeMs > h.engine.startMs + 60_000).map((p) => p.value!))).toBeLessThan(T.dbCpuModestMax);
  // Logs: lock and pool acquire timeouts.
  expect(logsOf(h.sink, 'shop-api', 'Timed out acquiring connection from pool').length).toBeGreaterThan(0);
  const lock = logsOf(h.sink, 'postgres', 'still waiting for ShareLock').length + logsOf(h.sink, 'postgres', 'canceling statement due to statement timeout').length;
  expect(lock).toBeGreaterThan(0);
}

/** `sec`: how far back to look (longer where a crash loop leaves the last minute without traffic). */
function availabilitySeqScansShortNextToPayment(h: Harness, sec = 60): void {
  const scans = histMean(h, 'db.client.operation.duration', { 'db.collection.name': 'reservations' }, sec);
  expect(scans).toBeGreaterThan(T.seqScanMeanSec[0]);
  expect(scans).toBeLessThan(T.seqScanMeanSec[1]);
  expect(rate(h, 'postgresql.sequential_scans', { 'db.collection.name': 'reservations' }, sec)).toBeGreaterThan(0);
  // The slow quarter of payment calls (4-6 s) dwarfs the scans.
  const pay = histDelta(h.sink, { name: 'http.client.request.duration' }, ...win(h, Math.max(120, sec)));
  expect(quantile(pay, 0.9)).toBeGreaterThan(scans * 10);
}

function cacheBursts(h: Harness): void {
  const hits = metric(h.sink, { name: 'redis.keyspace.hits' });
  const misses = metric(h.sink, { name: 'redis.keyspace.misses' });
  const ratios: number[] = [];
  for (let i = 1; i < hits.length; i++) {
    const dh = hits[i]!.value! - hits[i - 1]!.value!;
    const dm = misses[i]!.value! - misses[i - 1]!.value!;
    if (dh + dm > 50) ratios.push(dh / (dh + dm));
  }
  const sorted = [...ratios].sort((a, b) => a - b);
  expect(sorted[Math.floor(sorted.length / 2)]!).toBeGreaterThan(T.cacheHitHigh);
  expect(sorted[0]!).toBeLessThan(T.cacheBurstLow);
  expect(maxOf(h, 'redis.keys.expired')).toBeGreaterThan(0);
}

function connectionCeiling(h: Harness): void {
  expect(Math.max(...metric(h.sink, { name: 'postgresql.backends' }).map((p) => p.value!))).toBeGreaterThanOrEqual(T.backendsNearCeiling);
  expect(logsOf(h.sink, 'postgres', 'sorry, too many clients already').length).toBeGreaterThan(0);
}

function rateLimitedWithImmediateRetries(h: Harness): void {
  const mid = h.engine.startMs + (h.now() - h.engine.startMs) / 2;
  const c429 = (to: number) => histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.response.status_code': 429 } }, h.engine.startMs, to).count;
  expect(c429(h.now())).toBeGreaterThan(c429(mid));
  expect(c429(mid)).toBeGreaterThan(0);
  const retried = logsOf(h.sink, 'shop-api').filter((l) => l.attrs['http.response.status_code'] === 429 && Number(l.attrs['http.request.resend_count']) >= 1);
  expect(retried.length).toBeGreaterThan(0);
}

function leakStillTrendsButRestartsLater(h: Harness): void {
  expect(heapRises(h.sink, 1.3)).toBe(true);
  const oom = firstOomSec(h.sink, h.engine.startMs);
  // The convoy forms within seconds; the restarts come much later (or not yet).
  if (oom !== null) expect(oom).toBeGreaterThan(INCIDENT3_AT_SEC + T.convoyOnsetSec * 2);
}

/**
 * Four leaking 512 MiB replicas at 5x (branch C): pods are OOM-killed every few minutes and restarts cascade into
 * stretches with no ready pod, where the ingress answers 503. When pods are up, checkouts still wait on the slow
 * payment inside the transaction.
 */
function crashLoopWithConvoy(h: Harness): void {
  expect(logsOf(h.sink, 'k8s-events', 'OOMKilled').length).toBeGreaterThanOrEqual(4);
  const noPod = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'error.type': 'no_ready_pod' } }, h.engine.startMs, h.now()).count;
  expect(noPod).toBeGreaterThan(0);
  expect(logsOf(h.sink, 'shop-api', 'no ready endpoints for service wintergear/shop-api').length).toBeGreaterThan(0);
  const slowInTx = spansOf(h.sink).filter((s) => s.name === 'POST' && s.kind === 'client' && (s.endMs - s.startMs) / 1000 >= T.providerTailSec[0] * 0.97);
  expect(slowInTx.some((p) => spansOf(h.sink).some((b) => b.traceId === p.traceId && b.name === 'BEGIN' && b.endMs <= p.startMs + 1e-3))).toBe(true);
  const idle = metric(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }).map((p) => p.value!);
  expect(Math.max(...idle)).toBeGreaterThan(T.idleInTxMin);
  expect(logsOf(h.sink, 'shop-api', 'Timed out acquiring connection from pool').length).toBeGreaterThan(0);
}

function repeatedShortAvailabilitySpans(h: Harness): void {
  let best = 0;
  for (const root of spansOf(h.sink, 'POST /api/checkout')) {
    const inv = spansOf(h.sink).filter((s) => s.traceId === root.traceId && s.name === 'SELECT inventory');
    const pay = spansOf(h.sink).find((s) => s.traceId === root.traceId && s.name === 'POST' && s.kind === 'client');
    if (inv.length >= 3 && pay) {
      for (const s of inv) expect(s.endMs - s.startMs).toBeLessThan(pay.endMs - pay.startMs);
      best = Math.max(best, inv.length);
    }
  }
  expect(best).toBeGreaterThanOrEqual(3);
}

// ----------------------------------------------------------------------- the tests, keyed by a node of each group

const CHECKS: Record<string, { minutes: number; check: (h: Harness, evidence: string) => void | Promise<void> }> = {
  'n-root': {
    minutes: 7,
    check: (h) => {
      // Heap rises steadily per pod, GC duration rises, container restarts / OOMs.
      const segs = segmentsFirst(h);
      expect(segs.length).toBeGreaterThanOrEqual(2);
      for (const s of segs) {
        const values = s.map((p) => p.value!);
        expect(avg(values.slice(-6))).toBeGreaterThan(2 * avg(values.slice(0, 6)));
        // Steady: smoothed over 30 s, almost every step is upward.
        const smooth = values.map((_, i) => avg(values.slice(Math.max(0, i - 5), i + 1)));
        const ups = smooth.slice(6).filter((v, i) => v >= smooth[i + 5]!).length / (smooth.length - 6);
        expect(ups).toBeGreaterThan(0.85);
      }
      const gc = metric(h.sink, { name: 'v8js.gc.duration', instance: segs[0]![0]!.resource.instance, attrs: { 'v8js.gc.type': 'major' } }).filter((p) => p.startMs === segs[0]![0]!.startMs);
      const perSec = (pts: typeof gc) => (pts.at(-1)!.hist!.sum - pts[0]!.hist!.sum) / ((pts.at(-1)!.timeMs - pts[0]!.timeMs) / 1000);
      expect(perSec(gc.slice(-12))).toBeGreaterThan(3 * perSec(gc.slice(0, 12)));
      const oom = firstOomSec(h.sink, h.engine.startMs)!;
      expect(oom / 60).toBeGreaterThan(T.firstOomMinutes[0]);
      expect(oom / 60).toBeLessThan(T.firstOomMinutes[1]);
      expect(maxOf(h, 'k8s.container.restarts')).toBeGreaterThanOrEqual(1);
      // Traces: checkout spans grow longer near the restart.
      const early = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, h.engine.startMs + 30_000, h.engine.startMs + 120_000);
      const late = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, h.engine.startMs + oom * 1000 - 90_000, h.engine.startMs + oom * 1000);
      expect(quantile(late, 0.95)).toBeGreaterThan(T.checkoutGrowsBeforeRestart * quantile(early, 0.95));
      // Logs: OOM or restart messages tied to the release label; DB latency is normal in comparison.
      const o = logsOf(h.sink, 'k8s-events', 'OOMKilled')[0]!;
      expect(o.attrs['k8s.pod.label.version']).toBe('2026.11.2');
      const dbSelect = histDelta(h.sink, { name: 'db.client.operation.duration', attrs: { 'db.operation.name': 'SELECT' } }, h.engine.startMs, h.now());
      expect(quantile(dbSelect, 0.95)).toBeLessThan(T.dbNormalP95Sec);
      expect(counterDelta(h.sink, { name: 'db.client.connection.timeouts' }, h.engine.startMs, h.engine.startMs + oom * 1000 - 30_000)).toBe(0);
    },
  },
  'n-A': {
    minutes: 4,
    check: (h) => {
      // Traces: a long scan on reservations, then waiting in pool.acquire; the payment span stays flat.
      expect(histMean(h, 'db.client.operation.duration', { 'db.collection.name': 'reservations' })).toBeGreaterThan(T.seqScanMeanSec[0]);
      expect(spansOf(h.sink, 'SELECT reservations').some((s) => s.endMs - s.startMs > 20)).toBe(true);
      expect(spansOf(h.sink, 'pool.acquire').some((s) => s.endMs - s.startMs > 500)).toBe(true);
      const pay = histDelta(h.sink, { name: 'http.client.request.duration' }, ...win(h, 120));
      expect(quantile(pay, 0.5)).toBeGreaterThan(0.1);
      expect(quantile(pay, 0.5)).toBeLessThan(0.3);
      expect(quantile(pay, 0.95)).toBeLessThan(0.7);
      // Metrics: scans high and index scans low on reservations, pool wait high, moderate DB CPU.
      expect(rate(h, 'postgresql.sequential_scans', { 'db.collection.name': 'reservations' })).toBeGreaterThan(T.seqScansPerSecMin);
      expect(rate(h, 'postgresql.index.scans', { 'db.collection.name': 'reservations' })).toBe(0);
      expect(quantile(histDelta(h.sink, { name: 'db.client.connection.wait_time' }, ...win(h, 60)), 0.95)).toBeGreaterThan(T.poolWaitHighSec);
      const cpu = lastValues(h.sink, { name: 'system.cpu.utilization' }, h.now())[0]!;
      expect(cpu).toBeGreaterThan(T.dbCpuModestRange[0]);
      expect(cpu).toBeLessThan(T.dbCpuModestRange[1]);
      // Logs: slow SELECT with a sequential scan, no index usage.
      const slow = logsOf(h.sink, 'postgres', 'Seq Scan on reservations');
      expect(slow.length).toBeGreaterThan(0);
      expect(logsOf(h.sink, 'postgres', 'Index Scan using reservations')).toHaveLength(0);
    },
  },
  'n-B': {
    minutes: 4,
    check: (h) => {
      // Traces: repeated, individually fast availability spans; their number varies with the cart.
      const counts = new Set<number>();
      for (const root of spansOf(h.sink, 'POST /api/checkout')) {
        const inv = spansOf(h.sink).filter((s) => s.traceId === root.traceId && s.name === 'SELECT inventory');
        if (inv.length) {
          counts.add(inv.length);
          for (const s of inv) expect(s.endMs - s.startMs).toBeLessThan(T.shortSpanMs);
        }
      }
      expect(Math.max(...counts)).toBeGreaterThanOrEqual(8);
      expect(counts.size).toBeGreaterThanOrEqual(4);
      // Metrics: queries per request jump, DB CPU and pool usage rise, index scans not seq scans.
      const q = histDelta(h.sink, { name: 'shop.db.queries_per_request', attrs: { 'http.route': '/api/checkout' } }, ...win(h, 120));
      expect(quantile(q, 0.5)).toBeGreaterThanOrEqual(T.queriesPerRequestMin);
      expect(rate(h, 'postgresql.index.scans', { 'db.collection.name': 'inventory' })).toBeGreaterThan(T.invIndexScansPerSecMin);
      expect(rate(h, 'postgresql.sequential_scans', { 'db.collection.name': 'reservations' })).toBe(0);
      expect(lastValues(h.sink, { name: 'system.cpu.utilization' }, h.now())[0]!).toBeGreaterThan(T.dbCpuRisesAbove);
      expect(Math.max(...lastValues(h.sink, { name: 'db.client.connection.count', attrs: { 'db.client.connection.state': 'used' } }, h.now()))).toBeGreaterThan(T.poolUseRisesAbove);
      // Logs: legacy release tag and repeated SELECTs on inventory.
      expect(h.sink.logRecords.some((l) => l.resource.service === 'shop-api' && l.resource.version === '2026.10.4')).toBe(true);
      expect(logsOf(h.sink, 'postgres', 'FROM inventory WHERE sku = $1').length).toBeGreaterThan(5);
    },
  },
  'n-C': {
    minutes: 3,
    check: (h) => {
      // Postgres metrics: connections at the limit of 60; "too many clients already"; API memory still rising.
      connectionCeiling(h);
      expect(Math.max(...metric(h.sink, { name: 'postgresql.backends' }).map((p) => p.value!))).toBe(60);
      // Traces: failed pool acquire, no long SQL span on the rejected requests.
      const rejected = spansOf(h.sink, 'pool.acquire').filter((s) => s.attrs['error.type'] === 'too_many_clients');
      expect(rejected.length).toBeGreaterThan(0);
      for (const r of rejected.slice(0, 10)) {
        const sql = spansOf(h.sink).filter((s) => s.traceId === r.traceId && s.attrs['db.system.name'] === 'postgresql');
        expect(sql).toHaveLength(0);
        expect(r.endMs - r.startMs).toBeLessThan(100);
      }
      expect(heapRises(h.sink, 1.3)).toBe(true);
    },
  },
  'n-D': {
    minutes: 8,
    check: async (h) => {
      // Heap and GC time grow with request count; restarts come later than in Incident 1.
      expect(heapRises(h.sink, 1.5)).toBe(true);
      const oomD = firstOomSec(h.sink, h.engine.startMs);
      const root = await runNode('n-root', 8);
      const oomRoot = firstOomSec(root.sink, root.engine.startMs)!;
      expect(oomD === null || oomD > oomRoot).toBe(true);
      // Traces: long seq-scan spans on reservations plus broad latency growth. Logs: slow SELECTs, GC pressure.
      expect(histMean(h, 'db.client.operation.duration', { 'db.collection.name': 'reservations' }, 120)).toBeGreaterThan(T.seqScanMeanSec[0]);
      expect(logsOf(h.sink, 'postgres', 'Seq Scan on reservations').length).toBeGreaterThan(0);
      expect(logsOf(h.sink, 'shop-api', 'GC pressure').length).toBeGreaterThan(0);
      expect(quantile(histDelta(h.sink, { name: 'http.server.request.duration' }, ...win(h, 60)), 0.95)).toBeGreaterThan(1);
    },
  },
  'n-AA': { minutes: 5, check: (h) => convoy(h) },
  'n-AB': { minutes: 5, check: (h) => (convoy(h), availabilitySeqScansShortNextToPayment(h), cacheBursts(h)) },
  'n-AC': { minutes: 5, check: (h) => (convoy(h), connectionCeiling(h), availabilitySeqScansShortNextToPayment(h)) },
  'n-AD': { minutes: 5, check: (h) => (convoy(h), availabilitySeqScansShortNextToPayment(h), rateLimitedWithImmediateRetries(h)) },
  'n-BB': { minutes: 5, check: (h) => (convoy(h), repeatedShortAvailabilitySpans(h), cacheBursts(h)) },
  'n-BC': { minutes: 5, check: (h) => (convoy(h), repeatedShortAvailabilitySpans(h)) },
  'n-CA': { minutes: 5, check: (h) => (crashLoopWithConvoy(h), availabilitySeqScansShortNextToPayment(h, 240)) },
  'n-CB': { minutes: 5, check: (h) => (convoy(h), availabilitySeqScansShortNextToPayment(h)) },
  'n-CD': { minutes: 5, check: (h) => (crashLoopWithConvoy(h), connectionCeiling(h), availabilitySeqScansShortNextToPayment(h), rateLimitedWithImmediateRetries(h)) },
  'n-DB': { minutes: 5, check: (h) => (convoy(h), leakStillTrendsButRestartsLater(h), connectionCeiling(h), availabilitySeqScansShortNextToPayment(h)) },
  'n-DC': { minutes: 5, check: (h) => (convoy(h), leakStillTrendsButRestartsLater(h)) },
  'n-DD': {
    minutes: 7,
    check: (h) => {
      convoy(h);
      leakStillTrendsButRestartsLater(h);
      availabilitySeqScansShortNextToPayment(h);
      // Restart markers every 5 minutes with abandoned payment spans.
      expect(logsOf(h.sink, 'k8s-events', 'Rolling restart triggered by CronJob').length).toBeGreaterThanOrEqual(1);
      const aborted = spansOf(h.sink, 'POST /api/checkout').filter((s) => s.attrs['error.type'] === 'aborted');
      expect(aborted.some((root) => spansOf(h.sink).some((s) => s.traceId === root.traceId && s.name === 'POST' && s.kind === 'client' && s.attrs['error.type'] === 'aborted'))).toBe(true);
    },
  },
};

function segmentsFirst(h: Harness) {
  // The first container of each of the original pods.
  const byInstance = new Map<string, ReturnType<typeof metric>>();
  for (const p of metric(h.sink, { name: 'v8js.memory.heap.used' })) {
    const k = p.resource.instance;
    if (!byInstance.has(k)) byInstance.set(k, []);
    byInstance.get(k)!.push(p);
  }
  return [...byInstance.values()]
    .map((pts) => pts.filter((p) => p.startMs === pts[0]!.startMs))
    .filter((pts) => pts.length > 40)
    .slice(0, 2);
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('evidence descriptions in the design', () => {
  it('there are 17 distinct descriptions (root plus 16 at stages 1-2) and each has a test', () => {
    expect(groups.size).toBe(17);
    for (const [, ids] of groups) expect(ids.some((id) => id in CHECKS), ids.join(',')).toBe(true);
    expect(Object.keys(CHECKS)).toHaveLength(17);
  });

  for (const [id, spec] of Object.entries(CHECKS)) {
    const evidence = nodes[id]!.evidence;
    it(`${id}: ${evidence.slice(0, 70).replace(/\s+/g, ' ')}...`, async () => {
      const h = await runNode(id, spec.minutes);
      await spec.check(h, evidence);
    });
  }
});

describe('cross-checks', () => {
  it('with a short transaction in incident 3, idle-in-transaction stays flat', async () => {
    const base = states['n-AA']!;
    const h = makeHarness({ state: { ...base, paymentFlow: 'short-transaction' }, scenario: 'incident-3', seed: 'cross-1' });
    await h.run(4);
    const idle = metric(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }).map((p) => p.value!);
    expect(Math.max(...idle)).toBeLessThan(3);
  });

  it('with timeout+breaker, no payment span exceeds about 2 s', async () => {
    const base = states['n-AA']!;
    const h = makeHarness({ state: { ...base, paymentGuard: 'timeout+breaker' }, scenario: 'incident-3', seed: 'cross-2' });
    await h.run(4);
    const posts = spansOf(h.sink, 'POST').filter((s) => s.kind === 'client');
    expect(posts.length).toBeGreaterThan(0);
    for (const s of posts) expect((s.endMs - s.startMs) / 1000).toBeLessThanOrEqual(T.guardedPaymentMaxSec);
  });
});
