// Every route of the game, on simulated time: the real game server and simulator, with the lab services replaced by an
// in-memory store (offline-metrics.ts). Each repair the game offers is applied and closed in every way a player can
// (skipping ahead; closing live soon or late; closing after watching all 15 minutes), and the telemetry of those 15
// minutes must give the agreed verdict; the moment of closing must not change the result. Every route must go on to the
// next incident or the end. The histories are the ones a player gets. Run with `npm run test:paths`;
// PATHS_SEEDS=42,7 tries more seeds (about 15 minutes each).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAX_WAIT_SEC, readWritten } from '../../server/game/closing.ts';
import { playable } from '../../server/game/content.ts';
import { createGame, type GameEngine } from '../../server/game/engine.ts';
import { agreedVerdict, AGREED } from '../../server/game/expected.ts';
import { readHealth, verdictOf } from '../../server/game/health.ts';
import { openingRun, seedOf, SKIP_AFTER_MIN, skipRun } from '../../server/game/history.ts';
import { ACTIONS, FIRST_NODE, readDesign, repair, situationOf, type Action } from '../../server/game/path.ts';
import type { NewRun, Simulator } from '../../server/game/simulator.ts';
import { fileStore, type SavedGame } from '../../server/game/store.ts';
import { presetScenario } from '../../src/sim/contract.ts';
import { Runner } from '../../server/sim/runner.ts';
import { VirtualClock } from '../../server/sim/util/clock.ts';
import { OfflineStore } from './offline-metrics.ts';

const designFile = fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url));
const design = readDesign(designFile);
const SEEDS = (process.env.PATHS_SEEDS ?? '42').split(',').map((s) => s.trim());

/** The generator, run on a virtual clock, with the offline store in place of the lab services. */
class OfflineLab implements Simulator {
  readonly clock = new VirtualClock(Date.UTC(2026, 10, 23, 12));
  readonly store = new OfflineStore();
  private runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock: this.clock, sink: this.store });
  private runId: string | null = null;
  private runs = 0;
  readonly metrics = this.store.prometheus(() => this.clock.now());
  readonly events = this.store.loki(() => this.clock.now());

  async health() {
    return { running: true, runId: this.runId };
  }
  async progress() {
    return null;
  }
  async startRun(run: NewRun) {
    const runId = `r-offline-${++this.runs}`;
    this.store.begin(runId);
    const started = await this.runner.start({ ...run, runId });
    // Time passes only when the test says so.
    this.runner.stop();
    if (!started.ok) throw new Error(started.errors.join('; '));
    return (this.runId = runId);
  }
  async applyState(state: Parameters<Simulator['applyState']>[0]) {
    this.runner.engine!.applyState(state, this.runner.engine!.lastTickEnd);
  }
  async applyScenario(preset: string) {
    this.runner.engine!.applyScenario(presetScenario(preset)!);
  }
  /** Lets the given time pass in the live run. */
  readonly pass = async (ms: number) => {
    this.clock.advance(ms);
    await this.runner.engine!.advanceTo(this.clock.now());
  };
}

/** The repairs the game offers, node by node from the first incident, as far as their content reaches. */
const routes: { node: string; action: Action; target: string }[] = [];
const reachable = [FIRST_NODE];
for (const node of reachable) {
  for (const [i, { target }] of design.nodes[node].choices.entries()) {
    if (!playable(design, target)) continue;
    routes.push({ node, action: ACTIONS[i], target });
    if (situationOf(design, target) && !reachable.includes(target)) reachable.push(target);
  }
}
/** Agreed verdicts of repairs the game does not offer yet: checked on their history alone. */
const notOffered = Object.keys(AGREED).flatMap((node) =>
  ACTIONS.filter((action) => !routes.some((r) => r.node === node && r.action === action)).map((action) => ({ node, action })),
);

describe('the tree', () => {
  it('has an agreed verdict for every repair the game offers', () => {
    for (const { node } of routes) expect(AGREED[node], `agree the verdicts of ${node} (server/game/expected.ts)`).toBeDefined();
  });

  it('never leaves a player on an incident without a repair to apply', () => {
    for (const node of reachable) expect(routes.some((r) => r.node === node), node).toBe(true);
  });
});

describe.each(SEEDS)('game seed %s', (seedText) => {
  // The plain game seed is a number; others may be any text.
  const seed = /^\d+$/.test(seedText) ? Number(seedText) : seedText;
  const lab = new OfflineLab();
  const dir = mkdtempSync(join(tmpdir(), 'paths-'));
  const saveFile = join(dir, 'state.json');
  const files = fileStore(saveFile);
  /** The game as it stood when it first reached each incident. */
  const reached = new Map<string, SavedGame>();

  beforeAll(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterAll(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const newEngine = () =>
    createGame({ designFile, simulator: lab, metrics: lab.metrics, events: lab.events, store: files, now: () => lab.clock.now(), seed, sleep: lab.pass });
  const view = async (engine: GameEngine) => (await engine.view()).game!;

  /** A game at the opening of an incident, with its run written as a player's would be. */
  async function openAt(node: string): Promise<GameEngine> {
    if (node === FIRST_NODE) {
      const engine = newEngine();
      await engine.start();
      return engine;
    }
    const saved = reached.get(node);
    if (!saved) throw new Error(`No game reached ${node}: the repair that leads there failed.`);
    const index = saved.runs.length - 1;
    const runId = await lab.startRun(openingRun(situationOf(design, node)!, false, design.designMeta.states[node], seedOf(index, seed)));
    const atMs = lab.clock.now();
    files.save({ ...saved, runId, runs: [...saved.runs.slice(0, index), { runId, atMs }], openedAtMs: [...saved.openedAtMs.slice(0, -1), atMs] });
    return newEngine();
  }

  /** Reports the cause and applies the repair. */
  async function applyRepair(node: string, action: Action): Promise<GameEngine> {
    const engine = await openAt(node);
    expect(engine.report((await view(engine)).incidentId, design.nodes[node].diagnosis.primaryIds[0]).verdict).toBe('correct');
    const title = design.nodes[node].choices[ACTIONS.indexOf(action)].title;
    const option = (await view(engine)).options!.find((o) => o.title === title)!;
    expect((await engine.act(option.id)).applied).toBe(true);
    return engine;
  }

  /** Goes on from the closed incident, to the next one or the end. */
  async function goOn(engine: GameEngine, target: string) {
    await engine.proceed();
    const game = await view(engine);
    if (situationOf(design, target)) {
      expect(game.phase).toBe('investigating');
      expect(files.load()!.node).toBe(target);
      if (!reached.has(target)) reached.set(target, files.load()!);
    } else {
      expect(game.phase).toBe('finished');
      expect(game.debrief!.rating).toBe(design.nodes[target].assessment!.localTier);
      expect(game.debrief!.incidents.every((i) => i.requests)).toBe(true);
    }
  }

  describe.each(routes.map((r) => [`${r.node} ${r.action}`, r] as const))('%s', (_, { node, action, target }) => {
    const agreed = () => agreedVerdict(node, action);
    /** What the skip showed, which every other way of closing must show too. */
    let skipped: unknown;

    /** The closed incident: the agreed verdict, which the telemetry of its 15 minutes gives as well. */
    async function expectAgreed(engine: GameEngine) {
      const { outcome, mended } = await view(engine);
      expect(outcome!.verdict).toBe(agreed());
      expect(verdictOf(files.load()!.closures.at(-1)!.health), JSON.stringify(outcome!.readings)).toBe(agreed());
      expect(mended).toBe(agreed() === 'stable');
      return outcome!.readings;
    }

    it('closes with the agreed verdict after skipping ahead', async () => {
      const engine = await applyRepair(node, action);
      expect((await engine.skip()).closed).toBe(true);
      skipped = await expectAgreed(engine);
      // The shop the player sees fares as Grafana's numbers say.
      const { shop, runId } = await view(engine);
      const health = await readHealth(lab.metrics, runId, lab.clock.now());
      const checkout = shop!.checkout!;
      expect(Math.abs(checkout.failed - health.failedCheckouts! - health.providerFailures!)).toBeLessThan(0.07);
      expect(Math.abs(checkout.rejected - health.rejectedCheckouts!)).toBeLessThan(0.07);
      await goOn(engine, target);
    });

    it.each([2, 7])('closes live, from minute %i on, exactly as the skip does', async (minute) => {
      const engine = await applyRepair(node, action);
      const appliedAt = lab.clock.now();
      await lab.pass(minute * 60_000);
      let closed = (await engine.close()).closed;
      while (!closed && lab.clock.now() - appliedAt <= MAX_WAIT_SEC * 1000) {
        await lab.pass(30_000);
        closed = (await engine.close()).closed;
      }
      expect(closed, 'the incident can be closed').toBe(true);
      expect(await expectAgreed(engine)).toEqual(skipped);
      await goOn(engine, target);
    });

    it('closes with the agreed verdict after watching all 15 minutes', async () => {
      const engine = await applyRepair(node, action);
      const { runId } = await view(engine);
      await lab.pass((SKIP_AFTER_MIN + 1) * 60_000);
      expect((await engine.close()).closed).toBe(true);
      // Read from the run the player watched.
      expect(files.load()!.closures.at(-1)!.runId).toBe(runId);
      await expectAgreed(engine);
    });
  });

  describe.each(notOffered.map((r) => [`${r.node} ${r.action} (not offered yet)`, r] as const))('%s', (_, { node, action }) => {
    it('gives the agreed verdict over the 15 minutes after it', async () => {
      const situation = situationOf(design, node)!;
      const prev = design.designMeta.states[node];
      const next = repair(design, { node }, action).state;
      const startedAt = lab.clock.now();
      const runId = await lab.startRun(skipRun(situation, situation.index === 0, prev, next, seedOf(1, seed)));
      const health = await readWritten(lab.metrics, runId, startedAt - SKIP_AFTER_MIN * 60_000, lab.pass);
      expect(verdictOf(health)).toBe(agreedVerdict(node, action));
    });
  });
});
