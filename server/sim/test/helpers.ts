// Test helpers: run the engine on a virtual clock into an in-memory sink and query what it emitted.

import { INITIAL_STATE, presetScenario, type PresetName, type Scenario, type SystemState } from '../../../src/sim/contract.ts';
import { Engine } from '../engine.ts';
import { MemorySink, type LogRecord, type MetricPoint, type SpanRecord } from '../emit/types.ts';

export const T0 = Date.UTC(2026, 10, 23, 12, 0, 0);

export interface Harness {
  engine: Engine;
  sink: MemorySink;
  /** Advance the run by this many virtual minutes. */
  run(minutes: number): Promise<void>;
  now(): number;
  /** Minutes since the run started. */
  minutes(): number;
}

export function makeHarness(opts: { state?: SystemState; scenario?: Scenario | PresetName; seed?: string | number; startMs?: number } = {}): Harness {
  const sink = new MemorySink();
  const scenario = typeof opts.scenario === 'string' ? presetScenario(opts.scenario)! : (opts.scenario ?? presetScenario('baseline')!);
  const startMs = opts.startMs ?? T0;
  const engine = new Engine({ seed: opts.seed ?? 'test', runId: 'r-test-1', state: opts.state ?? INITIAL_STATE, scenario, startMs, sink });
  return {
    engine,
    sink,
    async run(minutes: number) {
      await engine.advanceTo(engine.lastTickEnd + minutes * 60_000, 3);
    },
    now: () => engine.lastTickEnd,
    minutes: () => (engine.lastTickEnd - startMs) / 60_000,
  };
}

export type MetricFilter = { name: string; attrs?: Record<string, string | number | boolean>; instance?: string; service?: string };

export function metric(sink: MemorySink, f: MetricFilter): MetricPoint[] {
  return sink.metricPoints.filter(
    (p) =>
      p.name === f.name &&
      (f.instance === undefined || p.resource.instance === f.instance) &&
      (f.service === undefined || p.resource.service === f.service) &&
      Object.entries(f.attrs ?? {}).every(([k, v]) => p.attrs[k] === v),
  );
}

export function logsOf(sink: MemorySink, service: string, bodyIncludes?: string): LogRecord[] {
  return sink.logRecords.filter((l) => l.resource.service === service && (bodyIncludes === undefined || l.body.includes(bodyIncludes)));
}

export function spansOf(sink: MemorySink, name?: string): SpanRecord[] {
  return sink.spanRecords.filter((s) => name === undefined || s.name === name);
}

// ---- cumulative-series helpers: deltas over a window, tolerant of counter resets (new startMs)

export interface HistDelta {
  count: number;
  sum: number;
  bounds: number[];
  counts: number[];
}

type Seg = { points: MetricPoint[] };

function segments(sink: MemorySink, f: MetricFilter): Seg[] {
  const map = new Map<string, Seg>();
  for (const p of metric(sink, f)) {
    const k = `${p.resource.instance}|${JSON.stringify(p.attrs)}|${p.startMs}`;
    let s = map.get(k);
    if (!s) map.set(k, (s = { points: [] }));
    s.points.push(p);
  }
  return [...map.values()];
}

/** Increase of a counter between two times, summed over all matching series. */
export function counterDelta(sink: MemorySink, f: MetricFilter, fromMs: number, toMs: number): number {
  let total = 0;
  for (const s of segments(sink, f)) {
    const before = [...s.points].filter((p) => p.timeMs <= fromMs).pop();
    const last = [...s.points].filter((p) => p.timeMs <= toMs).pop();
    if (!last) continue;
    total += last.value! - (before?.value ?? 0);
  }
  return total;
}

export function histDelta(sink: MemorySink, f: MetricFilter, fromMs: number, toMs: number): HistDelta {
  let out: HistDelta | null = null;
  for (const s of segments(sink, f)) {
    const before = [...s.points].filter((p) => p.timeMs <= fromMs).pop();
    const last = [...s.points].filter((p) => p.timeMs <= toMs).pop();
    if (!last || !last.hist) continue;
    if (!out) out = { count: 0, sum: 0, bounds: last.hist.bounds, counts: new Array(last.hist.counts.length).fill(0) };
    out.count += last.hist.count - (before?.hist?.count ?? 0);
    out.sum += last.hist.sum - (before?.hist?.sum ?? 0);
    last.hist.counts.forEach((c, i) => (out!.counts[i]! += c - (before?.hist?.counts[i] ?? 0)));
  }
  return out ?? { count: 0, sum: 0, bounds: [], counts: [] };
}

/** Quantile estimate with linear interpolation inside the bucket (like histogram_quantile). */
export function quantile(h: HistDelta, q: number): number {
  if (h.count <= 0) return NaN;
  const target = q * h.count;
  let acc = 0;
  for (let i = 0; i < h.counts.length; i++) {
    const c = h.counts[i]!;
    if (acc + c >= target) {
      const lo = i === 0 ? 0 : h.bounds[i - 1]!;
      const hi = i < h.bounds.length ? h.bounds[i]! : lo * 2;
      return c > 0 ? lo + ((hi - lo) * (target - acc)) / c : hi;
    }
    acc += c;
  }
  return NaN;
}

/** Latest value of a gauge-like series (summed across matching series at the last common time). */
export function lastValues(sink: MemorySink, f: MetricFilter, toMs: number): number[] {
  const byKey = new Map<string, MetricPoint>();
  for (const p of metric(sink, f)) {
    if (p.timeMs > toMs) continue;
    const k = `${p.resource.instance}|${JSON.stringify(p.attrs)}`;
    const cur = byKey.get(k);
    if (!cur || p.timeMs >= cur.timeMs) byKey.set(k, p);
  }
  return [...byKey.values()].filter((p) => p.timeMs >= toMs - 15_000).map((p) => p.value!);
}

// ---- evidence-test helpers

/** Series of a metric as segments (one per container incarnation), in time order. */
export function segmentsOf(sink: MemorySink, f: MetricFilter): MetricPoint[][] {
  return segments(sink, f).map((s) => s.points.sort((a, b) => a.timeMs - b.timeMs));
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** True when some container's heap grew by at least `factor` between its first and last samples. */
export function heapRises(sink: MemorySink, factor = 1.4): boolean {
  return segmentsOf(sink, { name: 'v8js.memory.heap.used' }).some((s) => s.length >= 20 && mean(s.slice(-5).map((p) => p.value!)) > factor * mean(s.slice(0, 5).map((p) => p.value!)));
}

/** Seconds of the run (relative to its start) at which the first OOMKilled event happened, or null. */
export function firstOomSec(sink: MemorySink, startMs: number): number | null {
  const o = logsOf(sink, 'k8s-events', 'OOMKilled')[0];
  return o ? (o.timeMs - startMs) / 1000 : null;
}
