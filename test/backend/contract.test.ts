// The control API contract (docs/backend-api.md), run against each backend: the generator (started here on a free port, no Docker
// needed) and, when BACKEND_REAL_URL is set (npm run test:backend:real), a running lab-operator. Same requests, same expectations.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INITIAL_STATE, PRESET_NAMES, presetScenario, validateScenario, validateState } from '../../src/sim/contract.ts';

interface Backend {
  name: string;
  url: string;
  stop?: () => void;
}

const simMain = fileURLToPath(new URL('../../server/sim/main.ts', import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

async function startSim(): Promise<Backend> {
  const port = await freePort();
  // no run at start (SIM_AUTOSTART=0), and an OTLP endpoint nobody listens on: the exporter drops what it cannot send
  const child: ChildProcess = spawn(process.execPath, [simMain], { env: { ...process.env, SIM_PORT: String(port), SIM_AUTOSTART: '0', OTLP_ENDPOINT: 'http://127.0.0.1:9' }, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`${url}/state`, { signal: AbortSignal.timeout(500) });
      return { name: 'sim', url, stop: () => child.kill() };
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  child.kill();
  throw new Error('the generator did not start');
}

async function call(base: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const transitionShape = { kind: expect.any(String), fields: expect.any(Array), description: expect.any(String), durationSec: expect.any(Number) };

function suite(get: () => Backend) {
  const api = (method: string, path: string, body?: unknown) => call(get().url, method, path, body);

  it('has no state, and refuses changes, before the first run', async () => {
    const before = await api('GET', '/state');
    // a real backend may already have a run from an earlier session: only a fresh one has nothing to report
    if (before.status === 404) {
      expect(before.json).toEqual({ error: expect.any(String) });
      for (const [method, path, body] of [['PUT', '/state', INITIAL_STATE], ['PUT', '/scenario', presetBody()], ['POST', '/scenario/preset/baseline', undefined]] as const) {
        const r = await api(method, path, body);
        expect(r.status, `${method} ${path}`).toBe(409);
        expect(r.json).toEqual({ error: expect.any(String) });
      }
    } else expect(before.status).toBe(200);
  });

  it('answers unknown paths with 404 and bodies that are not JSON with 400', async () => {
    const nope = await api('GET', '/no-such-path');
    expect(nope.status).toBe(404);
    expect(nope.json).toEqual({ error: expect.any(String) });
    const bad = await api('POST', '/run', '{not json');
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: expect.any(String) });
  });

  it('rejects an invalid run request with all the reasons, in the shared wording', async () => {
    const bad = await api('POST', '/run', { state: { ...INITIAL_STATE, replicas: 0 }, scenario: 'no-such-preset', backfillMinutes: 99, seed: { a: 1 } });
    expect(bad.status).toBe(400);
    const expected = validateState({ ...INITIAL_STATE, replicas: 0 });
    expect(expected.ok).toBe(false);
    const errors: string[] = bad.json.errors;
    for (const e of expected.ok ? [] : expected.errors) expect(errors).toContain(`state: ${e}`);
    expect(errors).toContain('scenario: unknown preset "no-such-preset"');
    expect(errors).toContain('backfillMinutes must be a number between 0 and 25');
    expect(errors).toContain('seed must be a number or a string');
  });

  describe('with a run', () => {
    let runId = '';
    beforeAll(async () => {
      const r = await api('POST', '/run', { runId: 'contract-test', state: INITIAL_STATE, scenario: 'baseline', backfillMinutes: 0, warmupMinutes: 0.2 });
      expect(r.status).toBe(200);
      runId = r.json.runId;
      // the real backend resets and warms up first; the generator is ready at once
      const deadline = Date.now() + 8 * 60_000;
      for (;;) {
        const s = await api('GET', '/state');
        if (s.status === 200 && (s.json.phase === undefined || s.json.phase === 'running') && s.json.settled) break;
        if (s.json?.phase === 'failed') throw new Error(`the run failed: ${s.json.error}`);
        if (Date.now() > deadline) throw new Error('the run did not settle');
        await new Promise((r) => setTimeout(r, 3000));
      }
    }, 10 * 60_000);

    it('starts a run and describes it', async () => {
      const r = await api('POST', '/run', { runId: 'contract-test', state: INITIAL_STATE, scenario: 'baseline', backfillMinutes: 0, warmupMinutes: 0.2 });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ runId: 'contract-test', state: INITIAL_STATE, backfillMinutes: 0, transitions: expect.any(Array), startedAt: expect.any(String), seed: expect.anything() });
      expect(r.json.scenario).toEqual(expect.objectContaining({ trafficMultiplier: 1 }));
      // the run was restarted: wait until it is usable again
      const deadline = Date.now() + 8 * 60_000;
      while (Date.now() < deadline) {
        const s = await api('GET', '/state');
        if ((s.json.phase === undefined || s.json.phase === 'running') && s.json.settled) return;
        await new Promise((r) => setTimeout(r, 3000));
      }
      throw new Error('the run did not settle');
    }, 10 * 60_000);

    it('reports the status in the shared shape', async () => {
      const s = await api('GET', '/state');
      expect(s.status).toBe(200);
      expect(s.json).toMatchObject({ runId, time: expect.any(String), state: INITIAL_STATE, scenario: expect.any(Object), transitions: expect.any(Array), settled: true, running: true });
      expect(Number.isNaN(Date.parse(s.json.time))).toBe(false);
      expect(s.json.settledAt === null || typeof s.json.settledAt === 'string').toBe(true);
      expect(Array.isArray(s.json.runtime.pods)).toBe(true);
      expect(s.json.runtime.pods.length).toBeGreaterThan(0);
      for (const p of s.json.runtime.pods) expect(p).toMatchObject({ name: expect.any(String), version: expect.any(String), restarts: expect.any(Number) });
      const h = await api('GET', '/health');
      expect(h.status).toBe(200);
      expect(h.json).toMatchObject({ status: 'ok', runId });
    });

    it('rejects an invalid state with the shared reasons and applies a valid one', async () => {
      const invalid = { ...INITIAL_STATE, replicas: 0, sqlTimeoutSec: 'x' };
      const bad = await api('PUT', '/state', invalid);
      const expected = validateState(invalid);
      expect(bad.status).toBe(400);
      expect(expected.ok).toBe(false);
      expect(bad.json).toEqual({ errors: expected.ok ? [] : expected.errors });

      const next = { ...INITIAL_STATE, sqlTimeoutSec: 3 };
      const ok = await api('PUT', '/state', next);
      expect(ok.status).toBe(200);
      expect(ok.json.runId).toBe(runId);
      expect(ok.json.transitions.length).toBeGreaterThan(0);
      for (const t of ok.json.transitions) expect(t).toEqual(transitionShape);
      expect(ok.json.transitions.some((t: { fields: string[] }) => t.fields.includes('sqlTimeoutSec'))).toBe(true);
      const s = await api('GET', '/state');
      expect(s.json.state.sqlTimeoutSec).toBe(3);
      expect(s.json.transitions).toEqual(ok.json.transitions);
      expect(s.json.settled).toBe(false); // a configuration change takes a while to reach the pods

      const same = await api('PUT', '/state', next);
      expect(same.status).toBe(200);
      expect(same.json.transitions).toEqual([]); // nothing changed, nothing to do
    });

    it('applies scenarios and presets, and refuses invalid ones', async () => {
      for (const name of PRESET_NAMES) {
        const r = await api('POST', `/scenario/preset/${name}`);
        expect(r.status, name).toBe(200);
        expect(r.json.scenario).toEqual(validateScenario(r.json.scenario).ok ? r.json.scenario : null);
      }
      const unknown = await api('POST', '/scenario/preset/nope');
      expect(unknown.status).toBe(404);
      expect(unknown.json.error).toContain('baseline');
      const sc = presetBody();
      const ok = await api('PUT', '/scenario', { ...sc, trafficMultiplier: 1 });
      expect(ok.status).toBe(200);
      expect(ok.json).toEqual({ scenario: { ...sc, trafficMultiplier: 1 } });
      const invalid = { ...sc, trafficMultiplier: -1 };
      const bad = await api('PUT', '/scenario', invalid);
      const expected = validateScenario(invalid);
      expect(bad.status).toBe(400);
      expect(expected.ok).toBe(false);
      expect(bad.json).toEqual({ errors: expected.ok ? [] : expected.errors });
      expect((await api('GET', '/state')).json.scenario).toEqual({ ...sc, trafficMultiplier: 1 });
    });

    it('stops: the run stays readable, health says stopped', async () => {
      const r = await api('POST', '/stop');
      expect(r.status).toBe(200);
      expect(r.json).toEqual({ status: 'stopped' });
      const s = await api('GET', '/state');
      expect(s.status).toBe(200);
      expect(s.json.running).toBe(false);
      expect(s.json.runId).toBe(runId);
      const h = await api('GET', '/health');
      expect(h.json).toMatchObject({ status: 'stopped', runId });
      expect([200, 503]).toContain(h.status); // the generator answers 503, the operator stays reachable (see docs/backend-api.md)
    });
  });
}

function presetBody() {
  return presetScenario('baseline')!;
}

describe('backend control API: generator', () => {
  let backend: Backend;
  beforeAll(async () => {
    backend = await startSim();
  }, 30_000);
  afterAll(() => backend?.stop?.());
  suite(() => backend);
});

const realUrl = process.env.BACKEND_REAL_URL?.replace(/\/+$/, '');
describe.skipIf(!realUrl)('backend control API: real (lab-operator)', () => {
  suite(() => ({ name: 'real', url: realUrl! }));
});
