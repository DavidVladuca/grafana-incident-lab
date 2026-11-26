import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { INITIAL_STATE, type PresetName, type SystemState } from '../../../src/sim/contract.ts';
import { applyAction } from '../../../src/sim/actions.ts';
import { createApi } from '../api.ts';
import { BASE_TIMING, loadConfig, scaleTiming } from '../config.ts';
import { Game, GameError } from '../game.ts';
import type { SimClient, SimStatus } from '../sim-client.ts';
import { tree } from './tree.ts';

class FakeSim implements SimClient {
  calls: string[] = [];
  states: SystemState[] = [];
  runs = 0;
  /** Polls that report "not settled" after each putState. */
  unsettledPolls = 2;
  private pending = 0;
  failPut = false;
  /** Status polls that answer "not ready" after startRun (a backend that warms up first); `fail` makes the run fail instead. */
  notReadyPolls = 0;
  failRun: string | null = null;
  private preparing = 0;

  async startRun(body: { state: SystemState; scenario: PresetName; backfillMinutes: number; seed?: number | string }) {
    this.runs++;
    this.preparing = this.notReadyPolls;
    this.calls.push(`run:${body.scenario}`);
    this.states.push(body.state);
    return { runId: `r-test-${this.runs}` };
  }
  async putState(state: SystemState) {
    if (this.failPut) throw new Error('simulator down');
    this.calls.push('put');
    this.states.push(state);
    this.pending = this.unsettledPolls;
  }
  async setPreset(name: PresetName) {
    this.calls.push(`preset:${name}`);
  }
  async status(): Promise<SimStatus> {
    if (this.failRun) return { runId: `r-test-${this.runs}`, settled: false, ready: false, failed: this.failRun };
    if (this.preparing > 0) {
      this.preparing--;
      return { runId: `r-test-${this.runs}`, settled: false, ready: false, readyAt: new Date(Date.now() + 60_000).toISOString() };
    }
    return { runId: `r-test-${this.runs}`, settled: this.pending-- <= 0 };
  }
  async stop() {
    this.calls.push('stop');
  }
  async healthy() {
    return true;
  }
}

const fastTiming = { ...BASE_TIMING, settlePollMs: 1, holdAfterSettleMs: 1, verificationMs: 1, recurrenceMs: 1 };

function setup(opts: { sleep?: (ms: number) => Promise<void> } = {}) {
  const sim = new FakeSim();
  const game = new Game({ tree, sim, timing: fastTiming, sleep: opts.sleep ?? (() => new Promise((r) => setTimeout(r, 1))) });
  return { sim, game };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const phase = (g: Game) => (g.view() as { phase: string | null }).phase;
const choicesOf = (g: Game) => (g.view() as { choices: { id: string; title: string }[] | null }).choices!;

/** The primary diagnosis for the node the game is on, taken from the tree (the test knows the script). */
const PRIMARY: Record<string, string> = {
  'n-root': 'Retained request objects / memory leak',
  'n-A': 'Missing composite index',
  'n-AA': 'External call inside DB transaction',
};

async function playIncident(game: Game, nodeId: string, titleStartsWith: string): Promise<string> {
  await until(() => phase(game) === 'diagnosing', `diagnosing ${nodeId}`);
  expect(game.diagnose(PRIMARY[nodeId]!).solved).toBe(true);
  const choice = choicesOf(game).find((c) => c.title.startsWith(titleStartsWith));
  expect(choice, `${nodeId}: ${titleStartsWith}`).toBeTruthy();
  await game.act(choice!.id);
  return choice!.title;
}

describe('a full game along the path that ends Resilient', () => {
  it('drives the simulator through incidents, verification and recurrence, then reports', async () => {
    const { sim, game } = setup();
    await game.start(42);
    expect(sim.calls).toEqual(['run:incident-1']);
    expect(sim.states[0]).toEqual(INITIAL_STATE);

    await playIncident(game, 'n-root', 'Patch retained-request memory leak');
    await playIncident(game, 'n-A', 'Create the missing composite index');
    await playIncident(game, 'n-AA', 'Deploy checkout with payment authorization outside');
    await until(() => phase(game) === 'finished', 'finished');

    expect(sim.calls).toEqual(['run:incident-1', 'put', 'preset:incident-2', 'put', 'preset:incident-3', 'put', 'preset:verification', 'preset:recurrence']);
    // The states pushed to the simulator are exactly what applyAction produces, in order.
    const a1 = applyAction(INITIAL_STATE, 'patch-leak');
    const a2 = applyAction(a1, 'create-index');
    const a3 = applyAction(a2, 'restructure-checkout');
    expect(sim.states.slice(1)).toEqual([a1, a2, a3]);

    const r = game.report();
    expect(r.health).toBe('Resilient');
    expect(r.verification).toEqual([]);
    expect(r.recurrence.map((i) => i.id).sort()).toEqual(['no-payment-guard', 'retry-storm']);
    expect(r.incidents.map((i) => i.action?.actionId)).toEqual(['patch-leak', 'create-index', 'restructure-checkout']);
    expect(r.totals).toMatchObject({ attempts: 3, firstTrySuccesses: 3 });
    expect(r.finalState).toEqual(a3);
  });
});

describe('diagnosis gates the actions', () => {
  it('keeps the actions locked until the primary cause is found; unlimited retries; verdicts are player-safe', async () => {
    const { game } = setup();
    await game.start();
    expect((game.view() as any).choices).toBeNull();
    await expect(game.act('c1')).rejects.toMatchObject({ status: 409 });

    expect(game.diagnose('Redis outage').verdict).toBe('wrong');
    expect(game.diagnose('Replica churn / restart loop')).toMatchObject({ verdict: 'real-not-root', solved: false });
    for (let i = 0; i < 40; i++) game.diagnose('Low hit ratio');
    expect((game.view() as any).diagnosis.attempts).toBe(42);
    expect(() => game.diagnose('not a catalog entry')).toThrowError(GameError);
    expect((game.view() as any).choices).toBeNull();

    expect(game.diagnose('Retained request objects / memory leak')).toMatchObject({ verdict: 'primary', solved: true });
    expect(choicesOf(game)).toHaveLength(4);
    expect(choicesOf(game).map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4']);
  });

  it('records attempts, first-try and secondaries for the report', async () => {
    const { game } = setup();
    await game.start();
    game.diagnose('Unbounded DB pool wait');
    game.diagnose('Retained request objects / memory leak');
    await game.act('c1');
    await until(() => phase(game) === 'diagnosing', 'incident 2');
    expect(game.diagnose('Missing composite index').solved).toBe(true);
    await game.act('c1');
    await until(() => phase(game) === 'diagnosing', 'incident 3');
    game.diagnose('External call inside DB transaction');
    await game.act('c1');
    await until(() => phase(game) === 'finished', 'finished');
    const r = game.report();
    expect(r.incidents[0]!.diagnosis).toMatchObject({ attempts: 2, firstTry: false, secondariesFound: ['Unbounded DB pool wait'] });
    expect(r.incidents[1]!.diagnosis).toMatchObject({ attempts: 1, firstTry: true });
    expect(r.totals.firstTrySuccesses).toBe(2);
  });

  it('Incident 2 after D (the tie): either fault unlocks the actions and the other is a found secondary', async () => {
    for (const [pick, other] of [['Retained request objects / memory leak', 'Missing composite index'], ['Missing composite index', 'Retained request objects / memory leak']]) {
      const { game } = setup();
      await game.start();
      game.diagnose('Retained request objects / memory leak');
      await game.act('c4'); // raise the memory limit
      await until(() => phase(game) === 'diagnosing', 'incident 2');
      expect(game.diagnose(pick!)).toMatchObject({ verdict: 'primary', solved: true });
      await game.act('c3'); // create the index
      await until(() => phase(game) === 'diagnosing', 'incident 3');
      game.diagnose('External call inside DB transaction');
      await game.act('c1');
      await until(() => phase(game) === 'finished', 'finished');
      expect(game.report().incidents[1]!.diagnosis.secondariesFound).toEqual([other]);
    }
  });
});

describe('a backend that gets the run ready first', () => {
  it('holds the game in "preparing" until the backend is ready, and refuses diagnoses and actions meanwhile', async () => {
    const { sim, game } = setup();
    sim.notReadyPolls = 4;
    await game.start();
    expect(phase(game)).toBe('preparing');
    expect((game.view() as { phaseEndsAt: string | null }).phaseEndsAt).not.toBeNull();
    expect((game.view() as { choices: unknown }).choices).toBeNull();
    expect(() => game.diagnose('Retained request objects / memory leak')).toThrowError(GameError);
    await expect(game.act('c1')).rejects.toMatchObject({ status: 409 });
    await until(() => phase(game) === 'diagnosing', 'diagnosing after the preparation');
    expect((game.view() as { phaseEndsAt: string | null }).phaseEndsAt).toBeNull();
    expect(game.diagnose('Retained request objects / memory leak').solved).toBe(true);
  });

  it('a run that fails to start ends the game with the reason', async () => {
    const { sim, game } = setup();
    sim.failRun = 'postgres did not come back';
    await game.start();
    await until(() => phase(game) === 'error', 'error');
    expect((game.view() as { error: string | null }).error).toBe('postgres did not come back');
  });

  it('a backend that is ready at once (the generator) opens the first incident without a preparing phase', async () => {
    const { game } = setup();
    await game.start();
    expect(phase(game)).toBe('diagnosing');
  });

  it('starting a new game while the first is still preparing cancels the wait', async () => {
    const { sim, game } = setup();
    sim.notReadyPolls = 50;
    await game.start();
    sim.notReadyPolls = 0;
    await game.start();
    expect(phase(game)).toBe('diagnosing');
    await new Promise((r) => setTimeout(r, 30));
    expect(phase(game)).toBe('diagnosing');
  });
});

describe('one game at a time', () => {
  it('rejects actions while settling, and a new game cancels the old timeline', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { sim, game } = setup({ sleep: () => gate });
    await game.start();
    game.diagnose('Retained request objects / memory leak');
    await game.act('c1');
    expect(phase(game)).toBe('settling');
    await expect(game.act('c1')).rejects.toMatchObject({ status: 409 });
    expect(() => game.diagnose('Missing composite index')).toThrowError(GameError);

    await game.start(); // replaces the first game while its timeline is parked in sleep
    expect(sim.runs).toBe(2);
    release();
    await new Promise((r) => setTimeout(r, 30));
    // The cancelled timeline must not touch the new game or the simulator.
    expect(sim.calls.filter((c) => c.startsWith('preset:'))).toEqual([]);
    expect(phase(game)).toBe('diagnosing');
    expect((game.view() as any).runId).toBe('r-test-2');
  });

  it('a failing simulator leaves the player in the choosing phase', async () => {
    const { sim, game } = setup();
    await game.start();
    game.diagnose('Retained request objects / memory leak');
    sim.failPut = true;
    await expect(game.act('c1')).rejects.toMatchObject({ status: 502 });
    expect(phase(game)).toBe('choosing');
  });

  it('has no report before the game ends', async () => {
    const { game } = setup();
    expect(() => game.report()).toThrowError(GameError);
    await game.start();
    expect(() => game.report()).toThrowError(GameError);
  });
});

describe('no spoilers before the game reveals them', () => {
  it('no response mentions choice outcomes, notes, evidence, answer keys or health until the report', async () => {
    const { game } = setup();
    const seen: string[] = [];
    const snap = () => seen.push(JSON.stringify(game.view()));
    await game.start();
    snap();
    seen.push(JSON.stringify(game.diagnose('Redis outage')));
    seen.push(JSON.stringify(game.diagnose('Replica churn / restart loop')));
    seen.push(JSON.stringify(game.diagnose('Retained request objects / memory leak')));
    snap();
    for (const [node, start] of [['n-root', 'Patch'], ['n-A', 'Create'], ['n-AA', 'Deploy checkout']] as const) {
      if (node !== 'n-root') await until(() => phase(game) === 'diagnosing', node);
      if (node !== 'n-root') game.diagnose(PRIMARY[node]!);
      snap();
      await game.act(choicesOf(game).find((c) => c.title.startsWith(start))!.id);
      for (let i = 0; i < 5; i++) {
        snap();
        await new Promise((r) => setTimeout(r, 3));
      }
    }
    await until(() => phase(game) === 'finished', 'finished');
    snap();
    const text = seen.join('\n');

    // Every text field of every node and choice, and of the events: none may reach a player before the report.
    const nodeTexts = Object.values(tree.nodes).flatMap((n) => [n.symptoms, n.scenario, n.evidence, n.rootCause, n.secondary, n.notes, n.outcome, ...n.choices.flatMap((c) => [c.immediate, c.later, c.notes])]);
    const eventTexts = tree.events.flatMap((e) => [e.name, e.trigger, e.objective]);
    const secrets = [...nodeTexts, ...eventTexts].filter((t) => t.length > 12);
    expect(secrets.length).toBeGreaterThan(300);
    for (const t of secrets) expect(text.includes(t), `leaked: ${t.slice(0, 60)}`).toBe(false);
    for (const word of ['"immediate"', '"later"', '"notes"', '"evidence"', '"rootCause"', '"secondary"', '"health"', '"tier"', '"answer', '"target"', 'Resilient', 'Outage', 'Degraded', 'Stable with debt', 'n-root', 'n-A', 'trigger']) {
      expect(text.includes(word), `leaked word ${word}`).toBe(false);
    }
    expect(text).not.toContain('"symptoms"');
    expect(text).not.toContain('"scenario"');
  });
});

describe('HTTP API', () => {
  let close: (() => void) | null = null;
  afterEach(() => close?.());

  async function serve() {
    const { sim, game } = setup();
    const server = createApi(game, sim);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => server.close();
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', origin: 'http://localhost:5173' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as any, cors: res.headers.get('access-control-allow-origin') };
    };
    return { call, sim };
  }

  it('plays a game over HTTP with the right status codes and the current run ID', async () => {
    const { call } = await serve();
    expect((await call('GET', '/health')).status).toBe(200);
    expect((await call('GET', '/game')).json).toMatchObject({ running: false });
    expect((await call('POST', '/game/diagnosis', { diagnosis: 'x' })).status).toBe(409);
    expect((await call('GET', '/game/report')).status).toBe(409);

    const start = await call('POST', '/game/start', { seed: 7 });
    expect(start.status).toBe(200);
    expect(start.cors).toBe('http://localhost:5173');
    expect(start.json).toMatchObject({ running: true, phase: 'diagnosing', runId: 'r-test-1', incident: { number: 1 }, choices: null });
    expect(Object.keys(start.json.catalog)).toHaveLength(6);

    expect((await call('POST', '/game/action', { choice: 'c1' })).status).toBe(409);
    expect((await call('POST', '/game/diagnosis', { diagnosis: 'nope' })).status).toBe(400);
    expect((await call('POST', '/game/diagnosis', { diagnosis: 'Redis outage' })).json).toMatchObject({ verdict: 'wrong', solved: false });
    const ok = await call('POST', '/game/diagnosis', { diagnosis: 'Retained request objects / memory leak' });
    expect(ok.json).toMatchObject({ verdict: 'primary', solved: true });
    expect(ok.json.game.choices).toHaveLength(4);
    expect((await call('POST', '/game/action', { choice: 'c9' })).status).toBe(400);
    const act = await call('POST', '/game/action', { choice: 'c1' });
    expect(act.status).toBe(200);
    expect(['settling', 'holding', 'diagnosing']).toContain(act.json.phase);
    expect((await call('POST', '/game/stop')).json).toMatchObject({ running: false });
    expect((await call('GET', '/nope')).status).toBe(404);
  });
});

describe('config', () => {
  it('scales only the waits the player sits through', () => {
    const t = scaleTiming(BASE_TIMING, 0.1);
    expect(t.holdAfterSettleMs).toBe(BASE_TIMING.holdAfterSettleMs / 10);
    expect(t.verificationMs).toBe(BASE_TIMING.verificationMs / 10);
    expect(t.settleTimeoutMs).toBe(BASE_TIMING.settleTimeoutMs);
    expect(loadConfig({ CONTROLLER_TIME_SCALE: '0.5' }).timing.recurrenceMs).toBe(BASE_TIMING.recurrenceMs / 2);
    expect(() => loadConfig({ CONTROLLER_TIME_SCALE: '0' })).toThrow();
    expect(loadConfig({}).port).toBe(4500);
    expect(loadConfig({}).bind).toBe('127.0.0.1');
  });
});
