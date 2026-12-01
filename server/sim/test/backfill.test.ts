import { describe, expect, it } from 'vitest';
import { INITIAL_STATE } from '../../../src/sim/contract.ts';
import { MemorySink } from '../emit/types.ts';
import { MAX_BACKFILL_MIN, previousState, Runner } from '../runner.ts';
import { VirtualClock } from '../util/clock.ts';
import { histDelta, logsOf, metric, quantile, T0 } from './helpers.ts';

const NOW = T0 + 123_000;

async function start(body: Record<string, unknown>) {
  const sink = new MemorySink();
  const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(NOW), sink });
  const r = await runner.start({ seed: 'backfill', runId: 'r-backfill-1', ...body });
  runner.stop();
  return { r, sink, runner };
}

describe('backfill', () => {
  it('says how far the history has got while it is being written, and nothing once it is written', async () => {
    const sink = new MemorySink();
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(NOW), sink });
    expect(runner.writingProgress()).toBeNull();
    const seen: number[] = [];
    const flush = sink.flush.bind(sink);
    sink.flush = async () => {
      seen.push(runner.writingProgress()!);
      return flush();
    };
    await runner.start({ seed: 'progress', runId: 'r-progress-1', backfillMinutes: 10, steps: [{ atMinutesAgo: 5, scenario: 'incident-1' }] });
    runner.stop();
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((p) => p >= 0 && p <= 1)).toBe(true);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
    expect(seen.at(-1)!).toBeGreaterThan(0.9);
    expect(runner.writingProgress()).toBeNull();
  });

  it('starts with 20 minutes of healthy history on the previous release, then rolls out the starting state', async () => {
    const { r, sink, runner } = await start({});
    expect(r.ok).toBe(true);
    const first = Math.min(...sink.metricPoints.map((p) => p.timeMs));
    expect(NOW - first).toBeGreaterThanOrEqual(20 * 60_000 - 10_000);
    expect(NOW - first).toBeLessThanOrEqual(20 * 60_000 + 10_000);

    // Before "now" every shop-api sample carries the old version; the new one appears with the deploy.
    const heap = metric(sink, { name: 'v8js.memory.heap.used' });
    const nowAligned = Math.floor(NOW / 5000) * 5000;
    const before = heap.filter((p) => p.timeMs <= nowAligned);
    expect(before.length).toBeGreaterThan(100);
    expect(new Set(before.map((p) => p.resource.version))).toEqual(new Set(['2026.10.4']));
    // The deploy is an event in the run's own time, after the backfill.
    expect(logsOf(sink, 'k8s-events', 'Scaled up replica set').every((l) => l.timeMs >= nowAligned)).toBe(true);
    expect(runner.engine!.state).toEqual(INITIAL_STATE);
    expect(runner.engine!.topology.rt.deployment.spec.version).toBe('2026.11.2');
    expect(logsOf(sink, 'k8s-events', 'OOMKilled')).toHaveLength(0);
  });

  it('the history is healthy baseline traffic, so Grafana never opens on an empty graph', async () => {
    const { sink } = await start({});
    const from = NOW - 18 * 60_000;
    const to = Math.floor(NOW / 5000) * 5000;
    const all = histDelta(sink, { name: 'http.server.request.duration' }, from, to);
    expect(all.count / ((to - from) / 1000)).toBeGreaterThan(350); // about 400 req/s at x1
    const co = histDelta(sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, from, to);
    expect(quantile(co, 0.95)).toBeLessThan(0.4);
    // One series per signal exists from the start of the history.
    for (const n of ['v8js.memory.heap.used', 'db.client.connection.count', 'postgresql.backends', 'k8s.deployment.available']) {
      expect(Math.min(...metric(sink, { name: n }).map((p) => p.timeMs)), n).toBeLessThan(NOW - 19 * 60_000);
    }
    expect(sink.spanRecords.length).toBeGreaterThan(1000);
    expect(sink.logRecords.length).toBeGreaterThan(1000);
  });

  it('samples of every series are in time order, so Prometheus never sees them out of order', async () => {
    const { sink } = await start({ backfillMinutes: 6 });
    const last = new Map<string, number>();
    for (const p of sink.metricPoints) {
      const k = `${p.resource.instance}|${p.name}|${JSON.stringify(p.attrs)}`;
      expect(p.timeMs, k).toBeGreaterThan(last.get(k) ?? -Infinity);
      last.set(k, p.timeMs);
    }
  });

  it('is limited to 25 minutes (Prometheus out-of-order window) and can be turned off', async () => {
    expect(MAX_BACKFILL_MIN).toBe(25);
    const ok = await start({ backfillMinutes: 25 });
    expect(ok.r.ok).toBe(true);
    const tooMuch = await start({ backfillMinutes: 26 });
    expect(tooMuch.r.ok).toBe(false);
    const none = await start({ backfillMinutes: 0 });
    expect(none.r.ok).toBe(true);
    expect(none.sink.metricPoints.length).toBe(0); // nothing is emitted until the first real tick
    expect(none.runner.engine!.state).toEqual(INITIAL_STATE);
  });

  it('a lead rolls the starting state out that long before now, so the memory climb is already visible', async () => {
    const { r, sink } = await start({ backfillMinutes: 20, leadMinutes: 3 });
    expect(r.ok).toBe(true);
    const nowAligned = Math.floor(NOW / 5000) * 5000;
    const deployAt = nowAligned - 3 * 60_000;
    const rollout = logsOf(sink, 'k8s-events', 'Scaled up replica set');
    expect(rollout.length).toBeGreaterThan(0);
    expect(rollout.every((l) => l.timeMs >= deployAt)).toBe(true);
    expect(Math.min(...rollout.map((l) => l.timeMs))).toBeLessThan(deployAt + 60_000);
    // The history reaches "now", the new pods have already grown, and none has crashed yet.
    const heap = metric(sink, { name: 'v8js.memory.heap.used' });
    expect(Math.max(...heap.map((p) => p.timeMs))).toBeGreaterThanOrEqual(nowAligned - 5000);
    const latest = heap.filter((p) => p.timeMs > nowAligned - 30_000 && p.resource.version === '2026.11.2');
    expect(Math.max(...latest.map((p) => p.value!))).toBeGreaterThan(220 * 1024 * 1024);
    expect(logsOf(sink, 'k8s-events', 'OOMKilled')).toHaveLength(0);
  });

  it('rejects a lead longer than the backfill', async () => {
    expect((await start({ backfillMinutes: 5, leadMinutes: 6 })).r.ok).toBe(false);
    expect((await start({ backfillMinutes: 0, leadMinutes: 1 })).r.ok).toBe(false);
    expect((await start({ leadMinutes: -1 })).r.ok).toBe(false);
  });

  it('writes a history of several steps, each at its time, and goes on from the last', async () => {
    const legacy = previousState(INITIAL_STATE);
    const scaled = { ...INITIAL_STATE, replicas: 4 };
    const { r, sink, runner } = await start({
      backfillMinutes: 20,
      state: legacy,
      scenario: 'baseline',
      steps: [
        { atMinutesAgo: 12, state: INITIAL_STATE, scenario: 'incident-1' },
        { atMinutesAgo: 6, state: scaled },
      ],
    });
    expect(r.ok).toBe(true);
    const nowAligned = Math.floor(NOW / 5000) * 5000;
    // The new release rolls out at the first step, not before.
    const rollout = logsOf(sink, 'k8s-events', 'Scaled up replica set');
    const deployAt = nowAligned - 12 * 60_000;
    expect(rollout.length).toBeGreaterThan(0);
    expect(Math.min(...rollout.map((l) => l.timeMs))).toBeGreaterThanOrEqual(deployAt);
    // Scaling to 4 happens at the second step.
    const scaledAt = nowAligned - 6 * 60_000;
    const toFour = rollout.filter((l) => / to 4$/.test(l.body));
    expect(toFour.length).toBeGreaterThan(0);
    expect(Math.min(...toFour.map((l) => l.timeMs))).toBeGreaterThanOrEqual(scaledAt);
    expect(Math.min(...toFour.map((l) => l.timeMs))).toBeLessThan(scaledAt + 60_000);
    expect(runner.engine!.state).toEqual(scaled);
    expect(runner.engine!.scenario.phase).toBe('incident-1');
  });

  it('rejects steps that are out of order, outside the history, empty, or mixed with a lead', async () => {
    const bad = [
      { steps: [] },
      { steps: [{ atMinutesAgo: 5, scenario: 'baseline' }, { atMinutesAgo: 8, scenario: 'baseline' }] },
      { steps: [{ atMinutesAgo: 30, scenario: 'baseline' }] },
      { steps: [{ atMinutesAgo: 5 }] },
      { steps: [{ atMinutesAgo: 5, scenario: 'no-such-preset' }] },
      { steps: [{ atMinutesAgo: 5, scenario: 'baseline' }], leadMinutes: 3 },
    ];
    for (const body of bad) expect((await start({ backfillMinutes: 20, ...body })).r.ok, JSON.stringify(body)).toBe(false);
  });

  it('the previous state differs from the starting state only in the release', () => {
    const prev = previousState(INITIAL_STATE);
    expect({ ...prev, release: INITIAL_STATE.release, memoryLeak: INITIAL_STATE.memoryLeak }).toEqual(INITIAL_STATE);
    expect(prev.release).toBe('legacy');
    expect(prev.memoryLeak).toBe(false);
  });
});
