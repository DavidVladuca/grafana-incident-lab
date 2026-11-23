import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_STATE } from '../../../src/sim/contract.ts';
import { createApi } from '../api.ts';
import { MemorySink } from '../emit/types.ts';
import { Runner } from '../runner.ts';
import { VirtualClock } from '../util/clock.ts';
import { T0 } from './helpers.ts';

async function setup() {
  const clock = new VirtualClock(T0 + 30_000);
  const sink = new MemorySink();
  const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock, sink });
  const server = createApi(runner);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { runner, server, call, sink, clock };
}

let cleanup: (() => void) | null = null;
afterEach(() => cleanup?.());

describe('control API', () => {
  it('has no run until POST /run, then serves state, accepts valid states and rejects invalid ones', async () => {
    const { runner, server, call, sink } = await setup();
    cleanup = () => {
      runner.stop();
      server.close();
    };
    expect((await call('GET', '/state')).status).toBe(404);
    expect((await call('PUT', '/state', INITIAL_STATE)).status).toBe(409);
    expect((await call('GET', '/health')).status).toBe(503);

    const run = await call('POST', '/run', { seed: 7, backfillMinutes: 5, runId: 'r-api-1' });
    expect(run.status).toBe(200);
    expect(run.json.runId).toBe('r-api-1');
    expect(run.json.transitions.map((t: any) => t.kind)).toContain('rolling-deploy'); // legacy -> new-leaky at run start
    expect((await call('GET', '/health')).status).toBe(200);
    expect(sink.metricPoints.length).toBeGreaterThan(100);
    // Backfilled data starts about 5 minutes before "now".
    const first = Math.min(...sink.metricPoints.map((p) => p.timeMs));
    expect(T0 + 30_000 - first).toBeGreaterThanOrEqual(5 * 60_000 - 10_000);

    const st = await call('GET', '/state');
    expect(st.status).toBe(200);
    expect(st.json.runId).toBe('r-api-1');
    expect(st.json.state).toEqual(INITIAL_STATE);
    expect(st.json.runtime.pods.length).toBeGreaterThanOrEqual(2);

    const bad = await call('PUT', '/state', { ...INITIAL_STATE, release: 'nope', replicas: 99 });
    expect(bad.status).toBe(400);
    expect(bad.json.errors.join(' ')).toContain('release');
    expect(bad.json.errors.join(' ')).toContain('replicas');

    const ok = await call('PUT', '/state', { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false, replicas: 4 });
    expect(ok.status).toBe(200);
    expect(ok.json.transitions.map((t: any) => t.kind).sort()).toEqual(['rolling-deploy', 'scale']);

    expect((await call('POST', '/scenario/preset/incident-3')).json.scenario.providers.primary.tailLatencyMs).toEqual([4000, 6000]);
    expect((await call('POST', '/scenario/preset/nope')).status).toBe(404);
    expect((await call('PUT', '/scenario', { phase: 'x' })).status).toBe(400);

    expect((await call('POST', '/stop')).status).toBe(200);
    expect((await call('GET', '/health')).status).toBe(503);
    expect((await call('POST', '/run', { backfillMinutes: 99 })).status).toBe(400);
  });
});
