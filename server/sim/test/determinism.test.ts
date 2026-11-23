import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, presetScenario, type SystemState } from '../../../src/sim/contract.ts';
import { MemorySink } from '../emit/types.ts';
import { makeHarness, T0, type Harness } from './helpers.ts';

const LEGACY: SystemState = { ...INITIAL_STATE, release: 'legacy', memoryLeak: false };

/** Everything the run emitted, with absolute times replaced by offsets from the run start. */
function normalise(sink: MemorySink, startMs: number) {
  const rel = (t: number) => Number((t - startMs).toFixed(3));
  return {
    metrics: sink.metricPoints.map((p) => JSON.stringify([p.resource, p.name, p.unit, p.kind, p.monotonic, p.attrs, rel(p.timeMs), rel(p.startMs), p.value, p.hist && { ...p.hist, exemplars: p.hist.exemplars?.map((e) => ({ ...e, timeMs: rel(e.timeMs) })) }])),
    spans: sink.spanRecords.map((s) => JSON.stringify({ ...s, startMs: rel(s.startMs), endMs: rel(s.endMs), events: s.events?.map((e) => ({ ...e, timeMs: rel(e.timeMs) })) })),
    // Messages may quote a wall-clock time (for example "shut down at 2026-11-23T..."): that is the offset itself.
    logs: sink.logRecords.map((l) => JSON.stringify({ ...l, body: l.body.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>'), timeMs: rel(l.timeMs) })),
  };
}

/** The same timeline every time: a baseline, a rolling deploy with infrastructure changes, then incident 3. */
async function play(h: Harness): Promise<void> {
  await h.run(2);
  h.engine.applyState({ ...INITIAL_STATE, release: 'new-safe', memoryLeak: false, indexPresent: true, cache: 'naive-5min', postgresMaxConnections: 150, restartEveryMin: 5 });
  await h.run(2);
  h.engine.applyScenario(presetScenario('incident-3')!);
  await h.run(3);
}

describe('determinism', () => {
  it('same seed and same state timeline give identical telemetry, apart from the wall-clock offset', async () => {
    const a = makeHarness({ state: LEGACY, scenario: 'baseline', seed: 'determinism', startMs: T0 });
    const b = makeHarness({ state: LEGACY, scenario: 'baseline', seed: 'determinism', startMs: T0 + 3 * 86_400_000 + 55_000 });
    await play(a);
    await play(b);
    const na = normalise(a.sink, T0);
    const nb = normalise(b.sink, T0 + 3 * 86_400_000 + 55_000);
    for (const kind of ['metrics', 'spans', 'logs'] as const) {
      expect(na[kind].length, kind).toBeGreaterThan(100);
      expect(nb[kind].length, kind).toBe(na[kind].length);
      const i = na[kind].findIndex((x, k) => x !== nb[kind][k]);
      expect(i, `${kind}: first difference at ${i}: ${na[kind][i]?.slice(0, 200)} vs ${nb[kind][i]?.slice(0, 200)}`).toBe(-1);
    }
  });

  it('a different seed gives different telemetry', async () => {
    const a = makeHarness({ state: LEGACY, scenario: 'baseline', seed: 'one' });
    const b = makeHarness({ state: LEGACY, scenario: 'baseline', seed: 'two' });
    await a.run(2);
    await b.run(2);
    const na = normalise(a.sink, T0);
    const nb = normalise(b.sink, T0);
    expect(na.spans).not.toEqual(nb.spans);
    expect(na.metrics).not.toEqual(nb.metrics);
    // Trace IDs differ too.
    expect(a.sink.spanRecords[0]!.traceId).not.toBe(b.sink.spanRecords[0]!.traceId);
  });
});
