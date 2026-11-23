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
      await engine.advanceTo(engine.lastTickEnd + minutes * 60_000, 50);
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
