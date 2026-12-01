// The game engine: path A -> A -> A against a fake simulator, what it refuses, what it keeps across a restart, what
// it never tells the browser, and its HTTP routes. One test plays against the generator's real control API.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INGEST_MS, MAX_WAIT_SEC, SETTLE_SEC, WAITING, WRITTEN_SETTLE_MS } from '../../server/game/closing.ts';
import { stories, watchOf } from '../../server/game/content.ts';
import { createGame, GameError } from '../../server/game/engine.ts';
import { openingRun, seedOf, SKIP_AFTER_MIN, SKIP_INCIDENT_MIN, SKIP_RECOVERY_MIN, skipRun } from '../../server/game/history.ts';
import { healthQueries, type Health } from '../../server/game/health.ts';
import type { Metrics, RouteMetrics } from '../../server/game/metrics.ts';
import { shopQueries } from '../../server/game/shop.ts';
import { readDesign, situationOf } from '../../server/game/path.ts';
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
const situation = (node: string) => situationOf(design, node)!;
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
  /** What the generator says about the history being written. */
  written: number | null;
}

function fakeSimulator() {
  const calls: unknown[][] = [];
  const sim: FakeSimulator = {
    calls,
    runId: null,
    down: false,
    runs: 0,
    written: null,
    async health() {
      if (sim.down) throw new Error('unreachable');
      return { running: true, runId: sim.runId };
    },
    async progress() {
      return sim.written;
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

/** The health reading of a shop that works, and of one that does not. */
const HEALTHY: Health = { checkoutsPerSec: 100, failedCheckouts: 0.001, providerFailures: 0.002, rejectedCheckouts: 0, serverErrors: 0.001, checkoutSec: 0.3, providerSec: 0.28, waiting: 0, restarts: 0, podsAvailable: 2 };
const TROUBLED: Health = { ...HEALTHY, failedCheckouts: 0.6, serverErrors: 0.5, checkoutSec: 2.4 };

/** Prometheus and Loki as they answer once a repair has taken effect, or while it has not. */
function fakeMetrics() {
  const health = healthQueries('RUN');
  const fake: Metrics & RouteMetrics & { settled: boolean; reading: Health | null; down: boolean; shopReads: number } = {
    settled: true,
    /** Overrides the health reading, whether or not the repair is in effect. */
    reading: null,
    down: false,
    /** How often the shop's endpoints were read. */
    shopReads: 0,
    async series(expr) {
      if (fake.down) throw new Error('unreachable');
      if (expr !== shopQueries(/lab_run_id="([^"]*)"/.exec(expr)![1]).responses) return [];
      fake.shopReads++;
      const ok = fake.settled;
      const labels = (status: string) => ({ http_route: '/api/checkout', http_response_status_code: status });
      return [{ labels: labels('200'), value: ok ? 100 : 20 }, ...(ok ? [] : [{ labels: labels('503'), value: 80 }])];
    },
    async query(expr) {
      if (fake.down) throw new Error('unreachable');
      if (expr.includes('increase(')) return expr.includes('error_type') ? 50 : 1000;
      const anyRun = expr.replace(/lab_run_id="[^"]*"/g, 'lab_run_id="RUN"');
      const name = (Object.keys(health) as (keyof Health)[]).find((n) => health[n] === anyRun);
      if (name) return (fake.reading ?? (fake.settled ? HEALTHY : TROUBLED))[name];
      if (expr.includes('k8s_container_restarts')) return 0;
      // Everything else asks whether the repair is in effect.
      if (expr.includes('k8s_event_reason')) return fake.settled ? 2 : 0;
      return fake.settled ? 1 : 0.5;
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
const newEngine = (simulator: Simulator = sim) =>
  createGame({ designFile, simulator, metrics, events: metrics, store: fileStore(saveFile()), now: () => clock, sleep: async (ms) => void (clock += ms) });
type Engine = ReturnType<typeof newEngine>;

const game = async (engine: Engine) => (await engine.view()).game!;

/** The ID under which a design repair (0 = A) is listed for the open incident. */
async function optionFor(engine: Engine, node: string, choice: number) {
  const title = design.nodes[node].choices[choice].title;
  return (await game(engine)).options!.find((o) => o.title === title)!.id;
}

/** Long enough after a repair for its effect to have held through the settle time. */
const SETTLED_MS = (SETTLE_SEC + 30) * 1000;

/** Waits until the signals can have settled, closes the incident and goes on. */
async function closeAndContinue(engine: Engine) {
  clock += SETTLED_MS;
  expect((await engine.close()).closed).toBe(true);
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
    // The first incident opens six minutes old, on the plain game seed.
    expect(sim.calls).toEqual([['start', openingRun(situation('n-root'), true, states['n-root'], 42)]]);
    expect(openingRun(situation('n-root'), true, states['n-root'], 42)).toMatchObject({ backfillMinutes: 20, steps: [{ atMinutesAgo: 6, state: states['n-root'], scenario: 'incident-1' }] });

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

      // Repairs B, C and D lead to incidents that have no content yet; in the last incident they end the game, so
      // they could be applied (tested below).
      if (i < 2) {
        for (const choice of [1, 2, 3]) {
          const result = await engine.act(await optionFor(engine, from, choice));
          expect(result.applied).toBe(false);
          expect(result.game).toEqual(open);
        }
      }
      expect(await status(() => engine.act('option-9'))).toBe(400);
      expect(sim.calls).toEqual([]);

      const chosen = await optionFor(engine, from, 0);
      expect((await engine.act(chosen)).applied).toBe(true);
      expect(sim.calls).toEqual([['state', states[to]]]);
      expect(await game(engine)).toMatchObject({ phase: 'recovering', appliedOptionId: chosen, recovery: watchOf(from, states[from], states[to]), outcome: null, mended: false });
      expect(open.recovery).toBeNull();
      expect(await status(() => engine.proceed())).toBe(409);

      // Called at once, before anything could show: too early.
      expect(await engine.close()).toMatchObject({ closed: false, unsettled: [WAITING['taking-effect']], game: { phase: 'recovering' } });
      // In effect, but not yet for long enough.
      clock += 30_000;
      expect(await engine.close()).toMatchObject({ closed: false, unsettled: [WAITING.changing] });
      expect((await game(engine)).mended).toBe(false);

      // The shop mends as soon as the signals have settled, before the player says anything.
      clock += SETTLED_MS;
      expect(await game(engine)).toMatchObject({ phase: 'recovering', mended: true, outcome: null });
      const call = await engine.close();
      expect(call).toMatchObject({ closed: true, unsettled: [], game: { phase: 'closed', mended: true } });
      expect(call.game!.outcome).toMatchObject({ how: 'live', verdict: 'stable', next: stories[from].next });
      expect(call.game!.outcome!.readings).toHaveLength(4);
      expect(await status(() => engine.close())).toBe(409);
      // Closing wrote the rest of the 15 minutes after the repair, as a skip would.
      expect(sim.calls.slice(1)).toEqual([['start', skipRun(situation(from), i === 0, states[from], states[to], seedOf(2 * i + 1))]]);

      sim.calls.length = 0;
      await engine.proceed();
      // Each next incident opens on a new run, from the system as the player left it.
      expect(sim.calls).toEqual(i < 2 ? [['start', openingRun(situation(to), false, states[to], seedOf(2 * i + 2))]] : []);
    }

    expect(await game(engine)).toMatchObject({ phase: 'finished', incidentNumber: 3, outcome: null, recovery: null });
    expect(await status(() => engine.proceed())).toBe(409);
    const saved = fileStore(saveFile()).load()!;
    expect(saved.repairs.map((r) => [r.action, r.fromNode, r.toNode])).toEqual(WALK.map((w) => ['A', w.from, w.to]));
    expect(saved.reports).toHaveLength(9);
    expect(saved.earlyCalls.map((c) => c.incidentId)).toEqual(WALK.flatMap((w) => [w.incidentId, w.incidentId]));
    expect(saved.closures.map((c) => [c.incidentId, c.verdict])).toEqual(WALK.map((w) => [w.incidentId, 'stable']));
    expect(saved.recoveries.map((c) => c.incidentId)).toEqual(WALK.map((w) => w.incidentId));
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
      await closeAndContinue(engine);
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

  it('goes on complaining until the shop works again, then brings in the reviews that follow', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    const before = (await game(engine)).incident.reviews.length;
    await engine.act(await optionFor(engine, 'n-root', 0));
    metrics.settled = false;
    clock += 200_000;
    const waiting = (await game(engine)).incident.reviews.length;
    expect(waiting).toBeGreaterThan(before);

    metrics.settled = true;
    clock += 3_000;
    await game(engine);
    clock += 60_000;
    const { reviews, reviewsAfterRecovery } = stories['n-root'];
    const texts = (await game(engine)).incident.reviews.map((r) => r.text);
    expect(texts.slice(0, 2)).toEqual([...reviewsAfterRecovery].reverse().map((r) => r.text));
    // Long after, the later complaints of a shop that stayed broken never arrive.
    clock += 3_600_000;
    expect((await game(engine)).incident.reviews).toHaveLength(waiting + reviewsAfterRecovery.length);
    for (const r of reviews.filter((r) => r.atSec > 200)) expect(texts).not.toContain(r.text);
  });

  it('never names the cause or a repair before the problem is found', async () => {
    for (const [id, { repairs: _repairs, note: _note, ...told }] of Object.entries(stories)) {
      expect(JSON.stringify(told), id).not.toMatch(/leak|memory|heap|\bOOM\b|restart|crash|index|\bquery|\block|transaction|rollback|hotfix/i);
    }
    const { repairs, next } = stories['n-root'];
    const watch = watchOf('n-root', states['n-root'], states['n-A']);
    const hidden = [...Object.values(repairs), watch.summary, ...watch.checks.map((c) => c.text), next!];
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
    await closeAndContinue(second);
    expect(await game(newEngine())).toMatchObject({ incidentId: 'incident-02', phase: 'investigating' });
  });

  it('starts without a game when the saved one cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const broken of ['{ half', '{"version":1,"step":7}', '{"version":7,"runId":"r","runs":[],"node":"n-A","step":1,"phase":"investigating","openedAtMs":[1],"reports":[],"repairs":[],"earlyCalls":[],"recoveries":[],"closures":[]}', 'null']) {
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

describe('closing the incident', () => {
  async function recovering() {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    return engine;
  }
  const saved = () => fileStore(saveFile()).load()!;

  it('waits until the change has been in effect for the settle time', async () => {
    const engine = await recovering();
    clock += SETTLE_SEC * 1000;
    expect((await engine.close()).closed).toBe(false);
    clock += 1000;
    expect((await engine.close()).closed).toBe(true);
  });

  it('can always close after the longest wait, whatever the signals do', async () => {
    const engine = await recovering();
    metrics.settled = false;
    clock += MAX_WAIT_SEC * 1000 - 1;
    expect(await engine.close()).toMatchObject({ closed: false, unsettled: [WAITING['taking-effect']] });
    clock += 1;
    expect(await engine.close()).toMatchObject({ closed: true, game: { phase: 'closed', outcome: { verdict: 'stable' } } });
    await engine.proceed();
    expect(await game(engine)).toMatchObject({ incidentId: 'incident-02', phase: 'investigating', mended: false });
  });

  it('gives the verdict agreed for the repair, with the readings of the 15 minutes after it', async () => {
    const engine = await recovering();
    // The shop is quiet while the player closes; the 15 minutes were not.
    clock += SETTLED_MS;
    sim.calls.length = 0;
    const write = sim.startRun;
    sim.startRun = async (run) => {
      metrics.reading = TROUBLED;
      return write(run);
    };
    const calledAt = clock;
    expect(await engine.close()).toMatchObject({ closed: true, game: { phase: 'closed', runId: 'r-fake-2', outcome: { how: 'live', verdict: 'stable' } } });
    expect(sim.calls).toEqual([['start', skipRun(situation('n-root'), true, states['n-root'], states['n-A'], seedOf(1))]]);
    expect(saved().closures[0]).toMatchObject({ how: 'live', runId: 'r-fake-2', verdict: 'stable', atMs: calledAt });
    expect(saved().closures[0].health).toMatchObject({ failedCheckouts: expect.closeTo(TROUBLED.failedCheckouts!), checkoutSec: expect.closeTo(TROUBLED.checkoutSec!) });
    expect(saved().closures[0].fromMs).toBe(calledAt - (SKIP_AFTER_MIN + SKIP_INCIDENT_MIN) * 60_000);
  });

  it('writes nothing when the player has watched the 15 minutes', async () => {
    const engine = await recovering();
    clock += SKIP_AFTER_MIN * 60_000 + INGEST_MS;
    sim.calls.length = 0;
    expect(await engine.close()).toMatchObject({ closed: true, game: { runId: 'r-fake-1', mended: true, outcome: { how: 'live', verdict: 'stable' } } });
    expect(sim.calls).toEqual([]);
    expect(saved().closures[0]).toMatchObject({ runId: 'r-fake-1', health: { restarts: 0, checkoutSec: expect.closeTo(HEALTHY.checkoutSec!) } });
  });

  it.each([2, 4, 7, 20])('closes the same way %i minutes after the repair as at any other time', async (minute) => {
    const engine = await recovering();
    clock += minute * 60_000;
    const { game: closedGame } = await engine.close();
    expect(closedGame!.outcome).toMatchObject({ verdict: 'stable', readings: expect.arrayContaining([{ label: 'Pods restarted', value: '0' }]) });
    expect(closedGame!.mended).toBe(true);
  });

  it('never brings the shop back after a repair whose verdict is not Stable, however it looks', async () => {
    const engine = newEngine();
    await engine.start();
    for (const { incidentId, from, cause } of WALK.slice(0, 2)) {
      engine.report(incidentId, cause);
      await engine.act(await optionFor(engine, from, 0));
      await closeAndContinue(engine);
    }
    engine.report('incident-03', 'application.payment_in_transaction');
    // The timeout and circuit breaker, which the reading of one quiet moment would call a success.
    await engine.act(await optionFor(engine, 'n-AA', 1));
    clock += SETTLED_MS;
    expect((await game(engine)).mended).toBe(false);
    expect(await engine.close()).toMatchObject({ closed: true, game: { mended: false, outcome: { verdict: 'still-failing' } } });
  });

  it('never tells the verdict before closing', async () => {
    const engine = await recovering();
    metrics.reading = TROUBLED;
    clock += 30_000;
    const early = await engine.close();
    expect(JSON.stringify(early)).not.toMatch(/still-failing|partly-stable|"stable"/);
  });

  it('counts nothing when the metrics cannot be read', async () => {
    const engine = await recovering();
    clock += SETTLED_MS;
    metrics.down = true;
    expect(await status(() => engine.close())).toBe(502);
    expect(await game(engine)).toMatchObject({ phase: 'recovering', mended: false });
    expect(saved().earlyCalls).toEqual([]);
    metrics.down = false;
    expect((await engine.close()).closed).toBe(true);
  });

  it('closes without readings after the longest wait when the metrics are away', async () => {
    const engine = await recovering();
    clock += MAX_WAIT_SEC * 1000;
    metrics.down = true;
    const { game: closedGame } = await engine.close();
    expect(closedGame!.outcome).toMatchObject({ verdict: 'stable' });
    expect(closedGame!.outcome!.readings.map((r) => r.value)).toEqual(Array(4).fill('Not available'));
  });

  it('keeps a closed incident across a restart', async () => {
    const engine = await recovering();
    clock += SETTLED_MS;
    await engine.close();
    expect(await newEngine().view()).toEqual(await engine.view());
  });

  it('counts calls repeated within the pause as one early call, and still closes during it', async () => {
    const engine = await recovering();
    const counted = () => saved().earlyCalls.length;

    clock += 30_000;
    metrics.settled = false;
    for (let click = 0; click < 5; click++) {
      expect((await engine.close()).unsettled.length).toBeGreaterThan(0);
      clock += 1_000;
    }
    expect(counted()).toBe(1);

    clock += EARLY_CALL_PAUSE_SEC * 1000 - 5_001;
    await engine.close();
    expect(counted()).toBe(1);
    clock += 1;
    await engine.close();
    expect(counted()).toBe(2);

    metrics.settled = true;
    clock += SETTLED_MS;
    expect((await engine.close()).closed).toBe(true);
    expect(counted()).toBe(2);
  });

  it('counts a double click once', async () => {
    const engine = await recovering();
    clock += SETTLED_MS;
    const both = await Promise.all([status(() => engine.close()), status(() => engine.close())]);
    expect(both.sort()).toEqual([200, 409]);
    expect(saved().closures).toHaveLength(1);
  });
});

describe('following the tree', () => {
  /** Plays to the last incident with repair A, then applies the given repair there. */
  async function lastIncident(choice: number) {
    const engine = newEngine();
    await engine.start();
    for (const { incidentId, from, cause } of WALK.slice(0, 2)) {
      engine.report(incidentId, cause);
      await engine.act(await optionFor(engine, from, 0));
      await closeAndContinue(engine);
    }
    engine.report('incident-03', 'application.payment_in_transaction');
    sim.calls.length = 0;
    expect((await engine.act(await optionFor(engine, 'n-AA', choice))).applied).toBe(true);
    return engine;
  }

  it('applies any repair of the last incident, and ends on the node it leads to', async () => {
    for (const [choice, end, verdict] of [[1, 'n-AAB', 'still-failing'], [2, 'n-AAC', 'stable'], [3, 'n-AAD', 'still-failing']] as const) {
      const engine = await lastIncident(choice);
      expect(sim.calls).toEqual([['state', states[end]]]);
      metrics.reading = TROUBLED;
      await engine.skip();
      metrics.reading = null;
      await engine.proceed();
      const { debrief } = await game(engine);
      expect(debrief!.rating).toBe(design.nodes[end].assessment!.localTier);
      expect(debrief!.incidents[2]).toMatchObject({ action: design.nodes['n-AA'].choices[choice].title, verdict });
    }
  });

  it('keeps a repair unavailable until the incident it leads to has content', async () => {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    // B leads to n-B, which has no story yet.
    expect(design.nodes['n-root'].choices[1].target).toBe('n-B');
    expect((await engine.act(await optionFor(engine, 'n-root', 1))).applied).toBe(false);
  });

  it('drops a saved game whose node is no longer that incident of the design', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const engine = newEngine();
    await engine.start();
    const saved = fileStore(saveFile()).load()!;
    fileStore(saveFile()).save({ ...saved, node: 'n-A' });
    expect(await newEngine().view()).toEqual({ game: null });
  });
});

describe('the shop', () => {
  const saved = () => fileStore(saveFile()).load()!;

  it('is shown how its endpoints fare now, and follows the run through a skip and the next incident', async () => {
    const engine = newEngine();
    await engine.start();
    metrics.settled = false;
    clock += 3_000;
    expect((await game(engine)).shop).toMatchObject({ checkout: { failed: 0.8 }, products: null });
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    metrics.settled = true;
    // A new run is read at once, however recently the last one was.
    expect((await engine.skip()).game!.shop).toMatchObject({ checkout: { failed: 0 } });
    expect(saved().runId).toBe('r-fake-2');
  });

  it('shares one reading between the tabs that ask within a moment', async () => {
    const engine = newEngine();
    await engine.start();
    await Promise.all([engine.view(), engine.view(), engine.view()]);
    expect(metrics.shopReads).toBe(1);
    clock += 3_000;
    await engine.view();
    expect(metrics.shopReads).toBe(2);
  });

  it('has no reading while a new run is written, after the end, or without metrics', async () => {
    const engine = newEngine();
    await engine.start();
    const write = sim.startRun;
    let during: unknown;
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    sim.startRun = async (run) => {
      during = (await engine.view()).game!.shop;
      return write(run);
    };
    await engine.skip();
    expect(during).toBeNull();
    clock += 3_000;
    metrics.down = true;
    expect((await game(engine)).shop).toBeNull();
  });
});

describe('skipping ahead', () => {
  async function recovering() {
    const engine = newEngine();
    await engine.start();
    engine.report('incident-01', 'application.memory_leak');
    await engine.act(await optionFor(engine, 'n-root', 0));
    sim.calls.length = 0;
    return engine;
  }
  const saved = () => fileStore(saveFile()).load()!;

  it('closes the incident on a new run whose history holds the repair and what came of it', async () => {
    const engine = await recovering();
    const answer = await engine.skip();
    expect(sim.calls).toEqual([['start', skipRun(situation('n-root'), true, states['n-root'], states['n-A'], seedOf(1))]]);
    expect(skipRun(situation('n-root'), true, states['n-root'], states['n-A'], 1).steps.map((s) => s.atMinutesAgo)).toEqual([21, SKIP_AFTER_MIN]);
    expect(answer).toMatchObject({ closed: true, unsettled: [], game: { runId: 'r-fake-2', phase: 'closed', mended: true, outcome: { verdict: 'stable' } } });
    expect(saved().runs.map((r) => r.runId)).toEqual(['r-fake-1', 'r-fake-2']);
    expect(saved().closures[0]).toMatchObject({ how: 'skipped', runId: 'r-fake-2', verdict: 'stable' });
    // The incident as it ended lies in the new run: from before the repair, until now.
    expect(clock - saved().closures[0].fromMs).toBeGreaterThan(SKIP_AFTER_MIN * 60_000);
    expect(saved().earlyCalls).toEqual([]);
  });

  it('closes with the agreed verdict, showing what the history holds', async () => {
    const engine = await recovering();
    metrics.settled = false;
    expect(await engine.skip()).toMatchObject({ closed: true, game: { phase: 'closed', mended: true, outcome: { verdict: 'stable' } } });
    expect(saved().closures[0].health).toMatchObject({ failedCheckouts: expect.closeTo(TROUBLED.failedCheckouts!), checkoutSec: expect.closeTo(TROUBLED.checkoutSec!) });
  });

  it('can follow some live watching, and is refused before a repair or after closing', async () => {
    const fresh = newEngine();
    await fresh.start();
    expect(await status(() => fresh.skip())).toBe(409);
    const engine = await recovering();
    clock += 30_000;
    expect((await engine.close()).closed).toBe(false);
    expect((await engine.skip()).closed).toBe(true);
    expect(await status(() => engine.skip())).toBe(409);
    expect(await status(() => engine.close())).toBe(409);
  });

  it('goes on to the next incident like a live close, and the result says it was skipped', async () => {
    const engine = await recovering();
    await engine.skip();
    await engine.proceed();
    expect(await game(engine)).toMatchObject({ incidentId: 'incident-02', phase: 'investigating', runId: 'r-fake-3' });
    for (const { incidentId, from, cause } of WALK.slice(1)) {
      engine.report(incidentId, cause);
      await engine.act(await optionFor(engine, from, 0));
      await engine.skip();
      await engine.proceed();
    }
    const { debrief } = await game(engine);
    expect(debrief!.incidents.map((i) => i.skipped)).toEqual([true, true, true]);
    expect(debrief!.incidents.every((i) => i.verdict === 'stable')).toBe(true);
  });

  it('moves the story on past the repair: the shop works again, long ago', async () => {
    const engine = await recovering();
    clock += 30_000;
    const answer = await engine.skip();
    expect(answer.game!.outcome!.how).toBe('skipped');
    const { reviewsAfterRecovery, reviews } = stories['n-root'];
    const shown = answer.game!.incident.reviews;
    const after = shown.filter((r) => reviewsAfterRecovery.some((x) => x.text === r.text));
    expect(after).toHaveLength(reviewsAfterRecovery.length);
    // About fifteen minutes after the repair, and the shop worked again about three minutes after it.
    for (const r of after) expect(r.minutesAgo).toBeGreaterThanOrEqual(10);
    // The complaints that would have come after the recovery never arrived.
    for (const r of reviews.filter((x) => x.atSec > 600)) expect(shown.map((x) => x.text)).not.toContain(r.text);
    expect(Number(answer.game!.incident.reported.split(' ')[0])).toBeGreaterThan(SKIP_AFTER_MIN);
  });

  it('dates the recovery as the new history does, even if it was noticed while watching', async () => {
    const engine = await recovering();
    clock += SETTLED_MS;
    expect((await game(engine)).mended).toBe(true);
    const startedAt = clock;
    await engine.skip();
    expect(saved().recoveries).toEqual([{ incidentId: 'incident-01', atMs: startedAt - (SKIP_AFTER_MIN - SKIP_RECOVERY_MIN) * 60_000 }]);
  });

  it('says what the player is waiting for while the run is written', async () => {
    const engine = await recovering();
    const waits: unknown[] = [];
    const write = sim.startRun;
    sim.startRun = async (run) => {
      waits.push((await engine.view()).game!.writing);
      return write(run);
    };
    await engine.skip();
    await engine.proceed();
    expect(waits).toEqual(['skip', 'next']);
    expect((await game(engine)).writing).toBeNull();
  });

  it('passes on how far the generator has got with the history, and nothing once it is written', async () => {
    const engine = await recovering();
    expect((await game(engine)).writingProgress).toBeNull();
    const seen: (number | null)[] = [];
    const write = sim.startRun;
    sim.startRun = async (run) => {
      sim.written = 0.4;
      seen.push((await engine.view()).game!.writingProgress);
      // The generator cannot say: the lab shows a bar of unknown length.
      sim.written = null;
      seen.push((await engine.view()).game!.writingProgress);
      return write(run);
    };
    await engine.skip();
    expect(seen).toEqual([0.4, null]);
    sim.written = 0.9;
    expect((await game(engine)).writingProgress).toBeNull();
  });

  it('does not call the simulation lost when a run is begun while it is being asked', async () => {
    const engine = await recovering();
    const health = sim.health;
    let release!: () => void;
    // The first question is answered only after the skip has switched runs.
    sim.health = () => new Promise((resolve) => (release = () => resolve({ running: false, runId: null })));
    const looking = engine.view();
    sim.health = health;
    await engine.skip();
    release();
    expect((await looking).game!.simulation).toBe('ok');
  });

  it('keeps the game going while the new run is written', async () => {
    const engine = await recovering();
    let seen: unknown;
    const write = sim.startRun;
    sim.startRun = async (run) => {
      // The generator reports no run of this game while it writes the history.
      sim.runId = null;
      seen = (await engine.view()).game!.simulation;
      return write(run);
    };
    await engine.skip();
    expect(seen).toBe('ok');
    expect((await game(engine)).simulation).toBe('ok');
  });
});

describe('the result', () => {
  /** Plays all three incidents: a wrong, a close and the right report, one early call, then closing. */
  async function playThrough(engine: Engine) {
    await engine.start();
    for (const { incidentId, from, cause } of WALK) {
      clock += 40_000;
      engine.report(incidentId, 'cache.redis_outage');
      engine.report(incidentId, 'database.pool_wait');
      engine.report(incidentId, cause);
      expect((await game(engine)).debrief).toBeNull();
      await engine.act(await optionFor(engine, from, 0));
      await engine.close();
      clock += SETTLED_MS;
      await engine.close();
      await engine.proceed();
    }
  }

  it('tells what the player did in each incident, what it cost and what is still at risk', async () => {
    const engine = newEngine();
    await playThrough(engine);
    const { debrief, runId } = await game(engine);
    expect(debrief).toMatchObject({ runId, finishedAtMs: clock, rating: design.nodes['n-AAA'].assessment!.localTier });
    // Each live close also waits for the history it writes to arrive.
    expect(debrief!.finishedAtMs - debrief!.startedAtMs).toBe(3 * (40_000 + SETTLED_MS + WRITTEN_SETTLE_MS));
    expect(debrief!.incidents).toHaveLength(3);
    for (const [i, incident] of debrief!.incidents.entries()) {
      const { cause, from } = WALK[i];
      expect(incident).toMatchObject({
        title: stories[from].title,
        cause: design.designMeta.diagnosisDefinitions[cause].label,
        firstTry: false,
        closeCauses: [design.designMeta.diagnosisDefinitions['database.pool_wait'].label],
        action: design.nodes[from].choices[0].title,
        toDiagnosisSec: 40,
        toCloseSec: SETTLED_MS / 1000,
        skipped: false,
        verdict: 'stable',
        earlyCalls: 1,
        requests: { total: 1000, failed: 50 },
      });
      expect(incident.reports.map((r) => r.verdict)).toEqual(['wrong', 'close', 'correct']);
    }
    // The design's risks, and that its rating leaves out the provider, which stays slow.
    expect(debrief!.risks).toEqual(design.nodes['n-AAA'].assessment!.recurrenceIssues.map((r) => r.explanation));
    expect(debrief!.providerStillSlow).toBe(true);
  });

  it('counts requests from the opening of each incident to its closing', async () => {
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
    // The history written at closing begins before the repair, with the incident.
    for (const [expr] of totals) expect(expr).toContain(`[${(SKIP_AFTER_MIN + SKIP_INCIDENT_MIN) * 60}s]`);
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
    expect(partial.incidents[0].toCloseSec).toBe(SETTLED_MS / 1000);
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
      expect((await call('POST', '/close')).json).toMatchObject({ closed: false, game: { phase: 'recovering' } });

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
    const run = await runner.start({ ...openingRun(situation('n-root'), true, states['n-root'], seedOf(0)) });
    runner.stop();
    expect(run.ok).toBe(true);

    const before = sink.logRecords.filter((l) => l.timeMs < now);
    const crashes = before.filter((l) => l.resource.service === 'k8s-events' && l.body.includes('OOMKilled'));
    expect(crashes.length).toBeGreaterThanOrEqual(2);
    expect(before.filter((l) => l.body.startsWith('GC pressure')).length).toBeGreaterThan(0);
  });

  it('starts a run and plays the path through its control API', async () => {
    // Only the system's state is checked here; keeping a whole run's telemetry would only slow it down.
    const sink = new (class extends MemorySink {
      metrics() {}
      spans() {}
      logs() {}
    })();
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: new VirtualClock(Date.UTC(2026, 10, 23, 12)), sink });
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
        await closeAndContinue(engine);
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
