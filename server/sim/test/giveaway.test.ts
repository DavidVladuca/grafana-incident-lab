// Nothing in the telemetry may reveal the answer or that it is simulated: no internal release ID, node ID, fault flag,
// and no words like "leak", "defect", "inject" or "synthetic" in any attribute, metric name or log body.
// The scan runs over the encoded OTLP payloads, i.e. exactly what leaves the generator.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, presetScenario, type SystemState } from '../../../src/sim/contract.ts';
import { DEFAULT_CONTEXT, encodeLogs, encodeMetrics, encodeSpans } from '../emit/otlp.ts';
import { makeHarness, type Harness } from './helpers.ts';

const design = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8'));
const states: Record<string, SystemState> = design.designMeta.states;

const FORBIDDEN = new RegExp(
  [
    'new-leaky', 'new-safe', 'legacy', 'legacy-patched',
    '\\bn-root\\b', '\\bn-[A-D]{1,3}\\b',
    'leak', 'defect', 'inject', 'synthetic', 'simulat', 'generator', 'telemetry-sim',
    '\\bfault', 'hidden', 'incident', 'scenario', 'root.?cause', 'memoryLeak', 'lab\\.source', '\\bfake\\b', '\\bmock\\b',
  ].join('|'),
  'i',
);

function scan(h: Harness): string[] {
  const ctx = { runId: 'r-20261123-120000', ...DEFAULT_CONTEXT };
  const text = [JSON.stringify(encodeMetrics(h.sink.metricPoints, ctx)), JSON.stringify(encodeSpans(h.sink.spanRecords, ctx)), JSON.stringify(encodeLogs(h.sink.logRecords, ctx))].join('\n');
  const hits = new Set<string>();
  const re = new RegExp(FORBIDDEN.source, 'gi');
  for (const m of text.matchAll(re)) hits.add(text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40).replace(/\s+/g, ' '));
  return [...hits];
}

describe('no giveaways', () => {
  const runs: [string, () => Promise<Harness>][] = [
    ['incident 1 (n-root)', async () => {
      const h = makeHarness({ state: INITIAL_STATE, scenario: 'incident-1', seed: 'g1' });
      await h.run(8);
      return h;
    }],
    ['incident 2 states', async () => {
      const h = makeHarness({ state: states['n-B']!, scenario: 'incident-2', seed: 'g2' });
      await h.run(3);
      h.engine.applyState(states['n-C']!);
      await h.run(3);
      h.engine.applyState(states['n-AB']!);
      await h.run(3);
      return h;
    }],
    ['incident 3 with every mechanism and every kind of transition', async () => {
      const h = makeHarness({ state: states['n-AA']!, scenario: 'baseline', seed: 'g3' });
      await h.run(1);
      h.engine.applyScenario(presetScenario('incident-3')!);
      await h.run(2);
      h.engine.applyState({ ...states['n-DD']!, paymentGuard: 'timeout+breaker', paymentIdempotency: true, pgBouncer: true, cache: 'naive-5min', admissionRps: 50, clientBackoff: true, postgresMaxConnections: 150, dbSize: 'large', indexPresent: true, sqlTimeoutSec: 15, poolPerReplica: 12 });
      await h.run(4);
      h.engine.applyState({ ...states['n-AA']!, paymentFlow: 'short-transaction', paymentProvider: 'secondary' });
      await h.run(3);
      h.engine.applyScenario(presetScenario('recurrence')!);
      await h.run(2);
      return h;
    }],
  ];

  for (const [name, make] of runs) {
    it(`${name}: no internal release ID, node ID, fault flag or revealing word anywhere`, async () => {
      const h = await make();
      expect(h.sink.metricPoints.length).toBeGreaterThan(500);
      expect(h.sink.spanRecords.length).toBeGreaterThan(50);
      expect(h.sink.logRecords.length).toBeGreaterThan(50);
      expect(scan(h)).toEqual([]);
    });
  }

  it('players only ever see version strings', async () => {
    const h = makeHarness({ state: INITIAL_STATE, scenario: 'incident-1', seed: 'g4' });
    await h.run(2);
    const versions = new Set(h.sink.metricPoints.filter((p) => p.resource.service === 'shop-api').map((p) => p.resource.version));
    for (const v of versions) expect(['2026.10.4', '2026.10.5', '2026.11.2', '2026.11.3']).toContain(v);
  });
});
