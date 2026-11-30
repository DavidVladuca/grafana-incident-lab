import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import type { SystemState } from '../../../src/sim/contract.ts';
import { createApi } from '../api.ts';
import { MemorySink } from '../emit/types.ts';
import { Runner } from '../runner.ts';
import { VirtualClock } from '../util/clock.ts';
import { makeHarness, metric, T0 } from './helpers.ts';

const design = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8'));
const states: Record<string, SystemState> = design.designMeta.states;
const ids = Object.keys(states);

describe('all 85 design states', () => {
  it('PUT /state accepts every one, in sequence, on a running generator', async () => {
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(T0 + 30_000), sink: new MemorySink() });
    const server = createApi(runner);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await runner.start({ seed: 1, backfillMinutes: 1 });
      expect(ids).toHaveLength(85);
      for (const id of ids) {
        const res = await fetch(`${base}/state`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(states[id]) });
        expect(res.status, id).toBe(200);
      }
    } finally {
      runner.stop();
      server.close();
    }
  });

  it('each one runs: traffic flows and every pod emits process metrics, whatever the state', async () => {
    for (const id of ids) {
      const h = makeHarness({ state: states[id]!, scenario: 'incident-3', seed: `all-${id}` });
      await h.run(0.5);
      expect(metric(h.sink, { name: 'http.server.request.duration' }).length, id).toBeGreaterThan(0);
      expect(metric(h.sink, { name: 'v8js.memory.heap.used' }).length, id).toBeGreaterThan(0);
      expect(metric(h.sink, { name: 'postgresql.backends' }).length, id).toBeGreaterThan(0);
    }
    // 85 runs one after the other: a loaded or slower machine needs longer than the default three minutes.
  }, 600_000);
});
