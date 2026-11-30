// The game engine: path A -> A -> A against a fake simulator, what it refuses, what it keeps across a restart, what
// it never tells the browser, and its HTTP routes. One test plays against the generator's real control API.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stories } from '../../server/game/content.ts';
import { createGame, GAME_RUN, GameError } from '../../server/game/engine.ts';
import type { Metrics } from '../../server/game/metrics.ts';
import { readDesign } from '../../server/game/path.ts';
import { gameHandler } from '../../server/game/plugin.ts';
import { httpSimulator, type Simulator } from '../../server/game/simulator.ts';
import { fileStore } from '../../server/game/store.ts';
import { createApi } from '../../server/sim/api.ts';
import { MemorySink } from '../../server/sim/emit/types.ts';
import { Runner } from '../../server/sim/runner.ts';
import { VirtualClock } from '../../server/sim/util/clock.ts';
import { EARLY_CALL_PAUSE_SEC } from '../../src/game/session.ts';

const designFile = fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url));
const design = readDesign(designFile);
const states = design.designMeta.states;

/** The three incidents of the path: the correct report, and the node its first repair starts from and leads to. */
const WALK = [
  { incidentId: 'incident-01', from: 'n-root', to: 'n-A', cause: 'application.memory_leak' },
  { incidentId: 'incident-02', from: 'n-A', to: 'n-AA', cause: 'database.missing_index' },
  { incidentId: 'incident-03', from: 'n-AA', to: 'n-AAA', cause: 'application.payment_in_transaction' },
];

interface FakeSimulator extends Simulator {
  /** Every change the game asked for. */
  calls: unknown[][];
  runId: string | null;
  down: boolean;
  runs: number;
}

function fakeSimulator() {
  const calls: unknown[][] = [];
  const sim: FakeSimulator = {
    calls,
    runId: null,
    down: false,
    runs: 0,
    async health() {
      if (sim.down) throw new Error('unreachable');
      return { running: true, runId: sim.runId };
    },
    async startRun(run) {
      if (sim.down) throw new Error('unreachable');
      calls.push(['start', run]);
      return (sim.runId = `r-fake-${++sim.runs}`);
    },
    async applyState(state) {
      if (sim.down) throw new Error('unreachable');
      calls.push(['state', state]);
    },
    async applyScenario(preset) {
      if (sim.down) throw new Error('unreachable');
      calls.push(['scenario', preset]);
    },
  };
  return sim;
}

/** Answers the recovery queries as a settled system would, or as a troubled one. */
function fakeMetrics() {
  const answers: [query: string, settled: number, troubled: number][] = [
    ['k8s_container_restarts', 0, 2],
    ['pending_requests', 0, 500],
    ['histogram_quantile', 0.3, 2.4],
    ['sequential_scans', 0, 400],
    ['status_code=~"5.."', 0.002, 0.6],
    ['idle_in_transaction', 0, 40],
    ['service_version=', 1, 0.5],
  ];
  const fake: Metrics & { settled: boolean; down: boolean } = {
    settled: true,
    down: false,
    async query(expr) {
      if (fake.down) throw new Error('unreachable');
      if (expr.includes('increase(')) return expr.includes('error_type') ? 50 : 1000;
      const [, settled, troubled] = answers.find(([part]) => expr.includes(part))!;
      return fake.settled ? settled : troubled;
    },
  };
  return fake;
}

let dir: string;
let clock: number;
let sim: ReturnType<typeof fakeSimulator>;
let metrics: ReturnType<typeof fakeMetrics>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'game-'));
  clock = 1_000_000;
  sim = fakeSimulator();
  metrics = fakeMetrics();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const saveFile = () => join(dir, 'state.json');
const newEngine = (simulator: Simulator = sim) => createGame({ designFile, simulator, metrics, store: fileStore(saveFile()), now: () => clock });
type Engine = ReturnType<typeof newEngine>;

const game = async (engine: Engine) => (await engine.view()).game!;

/** The ID under which a design repair (0 = A) is listed for the open incident. */
async function optionFor(engine: Engine, node: string, choice: number) {
  const title = design.nodes[node].choices[choice].title;
  return (await game(engine)).options!.find((o) => o.title === title)!.id;
}

/** Waits until the recovery window lies after the repair, calls the incident resolved and goes on. */
async function resolveAndContinue(engine: Engine) {
  clock += 30_000;
  expect((await engine.resolve()).resolved).toBe(true);
  await engine.proceed();
}

const status = async (work: () => unknown) => {
  try {
    await work();
    return 200;
  } catch (error) {
    if (error instanceof GameError) return error.status;
    throw error;
  }
};

describe('path A -> A -> A', () => {
  it('walks from the first report to the end, changing the simulation as the design says', async () => {
    const engine = newEngine();
    expect(await engine.view()).toEqual({ game: null });

    await engine.start();
    expect(sim.calls).toEqual([['start', { seed: 42, state: states['n-root'], scenario: 'incident-1', backfillMinutes: 20, leadMinutes: 6 }]]);

    for (const [i, { incidentId, from, to, cause }] of WALK.entries()) {
      sim.calls.length = 0;
      expect(await game(engine)).toMatchObject({ incidentId, incidentNumber: i + 1, incidentCount: 3, phase: 'investigating', reports: [], options: null, simulation: 'ok' });

      // A close or wrong report is remembered and unlocks nothing.
      expect(engine.report(incidentId, 'cache.redis_outage').verdict).toBe('wrong');
      expect(engine.report(incidentId, 'database.pool_wait').verdict).toBe('close');
      expect((await game(engine)).options).toBeNull();
      expect(await status(() => engine.act('option-1'))).toBe(409);

      expect(engine.report(incidentId, cause).verdict).toBe('correct');
      const open = await game(engine);
      expect(open.phase).toBe('choosing');
      expect(open.reports.map((r) => r.verdict)).toEqual(['wrong', 'close', 'correct']);
      expect(open.options!.map((o) => o.title).sort()).toEqual(design.nodes[from].choices.map((c) => c.title).sort());

      // Repairs B, C and D do nothing.
      for (const choice of [1, 2, 3]) {
        const result = await engine.act(await optionFor(engine, from, choice));
        expect(result.applied).toBe(false);
        expect(result.game).toEqual(open);
      }
      expect(await status(() => engine.act('option-9'))).toBe(400);
      expect(sim.calls).toEqual([]);

      const chosen = await optionFor(engine, from, 0);
      expect((await engine.act(chosen)).applied).toBe(true);
      expect(sim.calls).toEqual([['state', states[to]]]);
      expect(await game(engine)).toMatchObject({ phase: 'recovering', appliedOptionId: chosen, recovery: stories[incidentId].recovery, outcome: null, mended: false });
      expect(open.recovery).toBeNull();
      expect(await status(() => engine.proceed())).toBe(409);

      // Called at once, before the signals could show anything: too early.
      expect(await engine.resolve()).toMatchObject({ resolved: false, unsettled: [expect.stringContaining('only just been applied')], game: { phase: 'recovering' } });
      clock += 30_000;
      metrics.settled = false;
      const early = await engine.resolve();
      expect(early.resolved).toBe(false);
      expect(early.unsettled.length).toBeGreaterThan(1);
      expect((await game(engine)).mended).toBe(false);

      // The shop mends as soon as the metrics do, before the player says anything.
      metrics.settled = true;
      expect(await game(engine)).toMatchObject({ phase: 'recovering', mended: true, outcome: null });
      const call = await engine.resolve();
      expect(call).toMatchObject({ resolved: true, unsettled: [], game: { phase: 'resolved', mended: true } });
      expect(call.game!.outcome!.next).toBe(stories[incidentId].next);
      expect(call.game!.outcome!.proof.length).toBeGreaterThan(1);
      expect(await status(() => engine.resolve())).toBe(409);

      sim.calls.length = 0;
      await engine.proceed();
      expect(sim.calls).toEqual(i < 2 ? [['scenario', `incident-${i + 2}`]] : []);
    }

    expect(await game(engine)).toMatchObject({ phase: 'finished', incidentNumber: 3, outcome: null, recovery: null });
    expect(await status(() => engine.proceed())).toBe(409);
    const saved = fileStore(saveFile()).load()!;
    expect(saved.repairs.map((r) => [r.action, r.fromNode, r.toNode])).toEqual(WALK.map((w) => ['A', w.from, w.to]));
    expect(saved.reports).toHaveLength(9);
    expect(saved.earlyCalls.map((c) => c.incidentId)).toEqual(WALK.flatMap((w) => [w.incidentId, w.incidentId]));
    expect(saved.resolutions.map((c) => c.incidentId)).toEqual(WALK.map((w) => w.incidentId));
    expect(saved.finishedAtMs).toBe(clock);
  });

  it('tells the browser neither the answers nor where a repair leads', async () => {
    const engine = newEngine();
    await engine.start();
    const before = JSON.stringify(await engine.view());
    for (const c of design.nodes['n-root'].choices) expect(before).not.toContain(c.title);
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    const after = JSON.stringify(await engine.view());
    expect(after).not.toMatch(/n-root|n-A|"action"|toNode|memoryLeak/);
  });

  it('lists the repairs in a fixed mixed order that does not put the right one in one place', async () => {
    const engine = newEngine();
    await engine.start();
    const places: string[] = [];
    for (const { incidentId, from, cause } of WALK) {
      engine.report(incidentId, cause);
      const chosen = await optionFor(engine, from, 0);
      places.push(chosen);
      await engine.act(chosen);
      await resolveAndContinue(engine);
    }
    expect(new Set(places).size).toBe(3);
  });
});

describe('the story', () => {
  it('brings in reviews as the incident goes on, newest first, and ages them', async () => {
    const engine = newEngine();
    await engine.start();
    const early = (await game(engine)).incident;
    expect(early.reviews.map((r) => r.minutesAgo)).toEqual([1, 3]);
    expect(early.reported).toBe('1 min ago');
    clock += 200_000;
    const later = (await game(engine)).incident;
    expect(later.reviews.length).toBeGreaterThan(early.reviews.length);
    expect(later.reviews.map((r) => r.minutesAgo)).toEqual([...later.reviews.map((r) => r.minutesAgo)].sort((a, b) => a - b));
    expect(later.reported).toBe('4 min ago');
  });

  it('ends the complaints with the repair, then brings in the reviews that follow it', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    clock += 200_000;
    const complaints = (await game(engine)).incident.reviews.length;
    await engine.act(await optionFor(engine, 'n-root', 0));
    clock += 60_000;
    expect((await game(engine)).incident.reviews).toHaveLength(complaints);
    // Long after, the later complaints of an unrepaired incident never arrive.
    clock += 3_600_000;
    const texts = (await game(engine)).incident.reviews.map((r) => r.text);
    const { reviews, reviewsAfterRepair } = stories['incident-01'];
    expect(texts.slice(0, 2)).toEqual([...reviewsAfterRepair].reverse().map((r) => r.text));
    expect(texts).toHaveLength(complaints + reviewsAfterRepair.length);
    for (const r of reviews.filter((r) => r.atSec > 200)) expect(texts).not.toContain(r.text);
  });

  it('never names the cause or a repair before the problem is found', async () => {
    for (const [id, { repairs: _repairs, recovery: _recovery, ...told }] of Object.entries(stories)) {
      expect(JSON.stringify(told), id).not.toMatch(/leak|memory|heap|\bOOM\b|restart|crash|index|\bquery|\block|transaction|rollback|hotfix/i);
    }
    const { repairs, recovery, next } = stories['incident-01'];
    const hidden = [...Object.values(repairs), recovery.summary, ...recovery.checks.map((c) => c.text), next!];
    const engine = newEngine();
    await engine.start();
    clock += 3_600_000;
    for (const text of hidden) expect(JSON.stringify(await engine.view())).not.toContain(text);
  });
});

describe('reports', () => {
  it('are refused without a game', async () => {
    const engine = newEngine();
    expect(await status(() => engine.report('incident-01', 'application.memory_leak'))).toBe(409);
    expect(await status(() => engine.report('incident-01', 'nonsense'))).toBe(404);
    expect(await engine.view()).toEqual({ game: null });
  });

  it('list a problem reported twice once, where it was last reported', async () => {
    const engine = newEngine();
    await engine.start();
    for (const id of ['cache.redis_outage', 'database.pool_wait', 'cache.redis_outage']) engine.report('incident-01', id);
    expect((await game(engine)).reports.map((r) => r.diagnosisId)).toEqual(['database.pool_wait', 'cache.redis_outage']);
  });

  it('refuses an incident that is not open yet', async () => {
    const engine = newEngine();
    await engine.start();
    expect(await status(() => engine.report('incident-03', 'application.payment_in_transaction'))).toBe(409);
    expect((await game(engine)).reports).toEqual([]);
  });

  it('does not count a report after the problem has been found', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    engine.report('incident-01', 'cache.redis_outage');
    expect((await game(engine)).reports).toHaveLength(1);
  });
});

describe('keeping the place', () => {
  it('a restarted game server goes on where the last one stopped', async () => {
    const first = newEngine();
    await first.start();
    first.report('incident-01', 'infrastructure.replica_churn');
    first.report('incident-01', 'application.memory_leak');
    await first.act(await optionFor(first, 'n-root', 0));

    const second = newEngine();
    expect(await second.view()).toEqual(await first.view());
    await resolveAndContinue(second);
    expect(await game(newEngine())).toMatchObject({ incidentId: 'incident-02', phase: 'investigating' });
  });

  it('starts without a game when the saved one cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const broken of ['{ half', '{"version":1,"step":7}', '{"version":3,"runId":"r","step":1,"phase":"investigating","openedAtMs":[1],"reports":[],"repairs":[],"earlyCalls":[],"resolutions":[]}', 'null']) {
      writeFileSync(saveFile(), broken);
      expect(await newEngine().view(), broken).toEqual({ game: null });
    }
  });

  it('a new game replaces the old one', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    await engine.start();
    expect(await game(engine)).toMatchObject({ runId: 'r-fake-2', phase: 'investigating', reports: [] });
  });
});

describe('trouble with the simulation', () => {
  it('stops the game when the simulation was restarted', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    sim.runId = 'r-someone-else';
    sim.calls.length = 0;
    expect((await game(engine)).simulation).toBe('lost');
    const chosen = await optionFor(engine, 'n-root', 0);
    expect(await status(() => engine.act(chosen))).toBe(409);
    expect(sim.calls).toEqual([]);
    expect((await game(engine)).phase).toBe('choosing');
  });

  it('keeps its place while the simulation cannot be reached, and works once it can', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    const chosen = await optionFor(engine, 'n-root', 0);
    sim.down = true;
    expect((await game(engine)).simulation).toBe('unreachable');
    expect(await status(() => engine.act(chosen))).toBe(502);
    expect(await status(() => engine.start())).toBe(502);
    sim.down = false;
    expect((await game(engine)).phase).toBe('choosing');
    expect((await engine.act(chosen)).applied).toBe(true);
  });

  it('does not advance when a change fails', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    const chosen = await optionFor(engine, 'n-root', 0);
    vi.spyOn(sim, 'applyState').mockRejectedValueOnce(new Error('rejected'));
    expect(await status(() => engine.act(chosen))).toBe(502);
    expect(await game(engine)).toMatchObject({ phase: 'choosing', appliedOptionId: null });
  });

  it('applies a double click once', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    const chosen = await optionFor(engine, 'n-root', 0);
    sim.calls.length = 0;
    const both = await Promise.all([status(() => engine.act(chosen)), status(() => engine.act(chosen))]);
    expect(both.sort()).toEqual([200, 409]);
    expect(sim.calls).toHaveLength(1);
  });
});

describe('marking as resolved', () => {
  async function recovering() {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    return engine;
  }

  it('waits until the window it judges lies after the repair', async () => {
    const engine = await recovering();
    clock += 29_000;
    expect((await engine.resolve()).resolved).toBe(false);
    clock += 1000;
    expect((await engine.resolve()).resolved).toBe(true);
  });

  it('counts nothing when the metrics cannot be read', async () => {
    const engine = await recovering();
    clock += 30_000;
    metrics.down = true;
    expect(await status(() => engine.resolve())).toBe(502);
    expect(await game(engine)).toMatchObject({ phase: 'recovering', mended: false });
    expect(fileStore(saveFile()).load()!.earlyCalls).toEqual([]);
    metrics.down = false;
    expect((await engine.resolve()).resolved).toBe(true);
  });

  it('keeps a resolved incident across a restart', async () => {
    const engine = await recovering();
    clock += 30_000;
    await engine.resolve();
    expect(await newEngine().view()).toEqual(await engine.view());
  });

  it('counts calls repeated within the pause as one early call, and still resolves during it', async () => {
    const engine = await recovering();
    const counted = () => fileStore(saveFile()).load()!.earlyCalls.length;

    clock += 30_000;
    metrics.settled = false;
    for (let click = 0; click < 5; click++) {
      expect((await engine.resolve()).unsettled.length).toBeGreaterThan(0);
      clock += 1_000;
    }
    expect(counted()).toBe(1);

    clock += EARLY_CALL_PAUSE_SEC * 1000 - 5_001;
    await engine.resolve();
    expect(counted()).toBe(1);
    clock += 1;
    await engine.resolve();
    expect(counted()).toBe(2);

    metrics.settled = true;
    expect((await engine.resolve()).resolved).toBe(true);
    expect(counted()).toBe(2);
  });

  it('counts a double click once', async () => {
    const engine = await recovering();
    clock += 30_000;
    const both = await Promise.all([status(() => engine.resolve()), status(() => engine.resolve())]);
    expect(both.sort()).toEqual([200, 409]);
    expect(fileStore(saveFile()).load()!.resolutions).toHaveLength(1);
  });
});

describe('the result', () => {
  /** Plays all three incidents: a wrong, a close and the right report, one early call, then the recovery. */
  async function playThrough(engine: Engine) {
    await engine.start();
    for (const { incidentId, from, cause } of WALK) {
      clock += 40_000;
      engine.report(incidentId, 'cache.redis_outage');
      engine.report(incidentId, 'database.pool_wait');
      engine.report(incidentId, cause);
      expect((await game(engine)).debrief).toBeNull();
      await engine.act(await optionFor(engine, from, 0));
      await engine.resolve();
      clock += 75_000;
      await engine.resolve();
      await engine.proceed();
    }
  }

  it('tells what the player did in each incident, what it cost and what is still at risk', async () => {
    const engine = newEngine();
    await playThrough(engine);
    const { debrief, runId } = await game(engine);
    expect(debrief).toMatchObject({ runId, finishedAtMs: clock, rating: design.nodes['n-AAA'].assessment!.localTier });
    expect(debrief!.finishedAtMs - debrief!.startedAtMs).toBe(3 * 115_000);
    expect(debrief!.incidents).toHaveLength(3);
    for (const [i, incident] of debrief!.incidents.entries()) {
      const { cause, from, incidentId } = WALK[i];
      expect(incident).toMatchObject({
        title: stories[incidentId].title,
        cause: design.designMeta.diagnosisDefinitions[cause].label,
        firstTry: false,
        closeCauses: [design.designMeta.diagnosisDefinitions['database.pool_wait'].label],
        action: design.nodes[from].choices[0].title,
        toDiagnosisSec: 40,
        toRecoverySec: 75,
        earlyCalls: 1,
        requests: { total: 1000, failed: 50 },
      });
      expect(incident.reports.map((r) => r.verdict)).toEqual(['wrong', 'close', 'correct']);
    }
    // The design's risks, and that its rating leaves out the provider, which stays slow.
    expect(debrief!.risks).toEqual(design.nodes['n-AAA'].assessment!.recurrenceIssues.map((r) => r.explanation));
    expect(debrief!.providerStillSlow).toBe(true);
  });

  it('counts requests from the opening of each incident to its confirmed recovery', async () => {
    const asked: [string, number | undefined][] = [];
    const answer = metrics.query;
    metrics.query = (expr, atMs) => {
      if (expr.includes('increase(')) asked.push([expr, atMs]);
      return answer(expr, atMs);
    };
    const engine = newEngine();
    await playThrough(engine);
    await engine.view();
    const totals = asked.filter(([expr]) => !expr.includes('error_type'));
    expect(totals).toHaveLength(3);
    for (const [expr] of totals) expect(expr).toContain('[115s]');
    expect(new Set(totals.map(([, at]) => at)).size).toBe(3);
    // Asked once: a complete result is kept.
    await engine.view();
    expect(asked).toHaveLength(6);
  });

  it('is still told when the metrics are away, and completed once they are back', async () => {
    const engine = newEngine();
    await playThrough(engine);
    const fresh = newEngine();
    metrics.down = true;
    const partial = (await game(fresh)).debrief!;
    expect(partial.incidents.map((i) => i.requests)).toEqual([null, null, null]);
    expect(partial.incidents[0].toRecoverySec).toBe(75);
    metrics.down = false;
    expect((await game(fresh)).debrief!.incidents[0].requests).toEqual({ total: 1000, failed: 50 });
  });

  it('survives a restart of the server and of the simulation, and goes with a new game', async () => {
    const engine = newEngine();
    await playThrough(engine);
    sim.runId = 'r-someone-else';
    expect((await game(newEngine())).debrief).toEqual((await game(engine)).debrief);
    await engine.start();
    expect(await game(engine)).toMatchObject({ phase: 'investigating', debrief: null });
  });
});

async function listen(server: ReturnType<typeof createServer>) {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('HTTP routes', () => {
  it('serves the game, and refuses anything else', async () => {
    // Vite strips the /game prefix before the handler sees the URL.
    const server = createServer(gameHandler(newEngine()));
    const base = await listen(server);
    const call = async (method: string, path: string, body?: string, type = 'application/json') => {
      const res = await fetch(base + path, { method, headers: { 'content-type': type }, body });
      return { status: res.status, json: (await res.json()) as any };
    };
    try {
      expect((await call('GET', '/')).json).toEqual({ game: null });
      expect((await call('POST', '/start')).json.game.phase).toBe('investigating');
      const report = await call('POST', '/diagnosis', JSON.stringify({ incidentId: 'incident-01', diagnosisId: 'application.memory_leak' }));
      expect(report.json.verdict).toBe('correct');
      const options = (await call('GET', '/?t=1')).json.game.options as { id: string; title: string }[];
      const right = options.find((o) => o.title === design.nodes['n-root'].choices[0].title)!;
      const applied = await call('POST', '/action', JSON.stringify({ optionId: right.id }));
      expect(applied.json).toMatchObject({ applied: true, game: { phase: 'recovering' } });
      expect((await call('POST', '/continue')).status).toBe(409);
      expect((await call('POST', '/resolve')).json).toMatchObject({ resolved: false, game: { phase: 'recovering' } });

      expect((await call('GET', '/start')).status).toBe(405);
      expect((await call('POST', '/')).status).toBe(405);
      expect((await call('GET', '/toString')).status).toBe(404);
      expect((await call('POST', '/start', '', 'text/plain')).status).toBe(415);
      expect((await call('POST', '/action', '{ half')).status).toBe(400);
      expect((await call('POST', '/action', '{}')).status).toBe(400);
      expect((await call('POST', '/diagnosis', JSON.stringify({ incidentId: 'x'.repeat(2000) }))).status).toBe(400);
    } finally {
      server.close();
    }
  });
});

describe('against the generator', () => {
  it('opens a game after both pods have crashed once, with the memory warnings in the logs', async () => {
    const now = Date.UTC(2026, 10, 23, 12);
    // Only the logs are of interest, and a whole run's metrics and traces take much memory.
    const sink = new (class extends MemorySink {
      metrics() {}
      spans() {}
    })();
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(now), sink });
    const run = await runner.start({ ...GAME_RUN, state: states['n-root'], scenario: 'incident-1' });
    runner.stop();
    expect(run.ok).toBe(true);

    const before = sink.logRecords.filter((l) => l.timeMs < now);
    const crashes = before.filter((l) => l.resource.service === 'k8s-events' && l.body.includes('OOMKilled'));
    expect(crashes.length).toBeGreaterThanOrEqual(2);
    expect(before.filter((l) => l.body.startsWith('GC pressure')).length).toBeGreaterThan(0);
  });

  it('starts a run and plays the path through its control API', async () => {
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(Date.UTC(2026, 10, 23, 12)), sink: new MemorySink() });
    const server = createApi(runner);
    const base = await listen(server);
    try {
      const engine = newEngine(httpSimulator(base));
      await engine.start();
      expect(runner.engine!.state).toEqual(states['n-root']);
      for (const { incidentId, from, to, cause } of WALK) {
        expect(runner.engine!.scenario.phase).toBe(`incident-${incidentId.slice(-1)}`);
        engine.report(incidentId, cause);
        expect((await engine.act(await optionFor(engine, from, 0))).applied).toBe(true);
        expect(runner.engine!.state).toEqual(states[to]);
        await resolveAndContinue(engine);
      }
      expect((await game(engine)).phase).toBe('finished');
      runner.stop();
      expect((await game(engine)).simulation).toBe('lost');
    } finally {
      runner.stop();
      server.close();
    }
  });
});
