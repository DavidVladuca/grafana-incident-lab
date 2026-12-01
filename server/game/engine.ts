// Runs a game: which incident is open (a node of the design tree), what the player has reported, which repair was
// applied, and the changes this makes to the running simulation. Each repair leads to the node its choice targets; a
// repair can be applied once that node has its content (content.ts, playable). Per incident: investigating -> (correct report) choosing -> (repair) recovering ->
// closed -> (continue) the next incident; continuing after the last one finishes the game. A recovering incident is
// closed live, once the change is in effect and the signals have settled (or the longest wait is over), or by skipping
// ahead: a new run whose history already holds the repair's aftermath. Every incident opens on a new run as well.
import type { DiagnosisFeedback } from '../../src/game/diagnose.ts';
import type { SystemState } from '../../src/sim/contract.ts';
import { EARLY_CALL_PAUSE_SEC, type ActionResponse, type CloseResponse, type Debrief, type Game, type GameResponse, type Incident, type SimulationStatus } from '../../src/game/session.ts';
import { assessClosing, assessSkipped, readingsOf, WAITING, type ClosingState } from './closing.ts';
import { playable, stories, watchOf } from './content.ts';
import { debriefOf } from './debrief.ts';
import type { Change } from './effects.ts';
import { OPEN_LEAD_MIN, openingRun, seedOf, SKIP_AFTER_MIN, SKIP_INCIDENT_MIN, SKIP_RECOVERY_MIN, skipRun } from './history.ts';
import { createGrader } from './grade.ts';
import type { Metrics } from './metrics.ts';
import { FIRST_NODE, readDesign, repair, situationOf, STAGES, type Situation } from './path.ts';
import type { NewRun, Simulator } from './simulator.ts';
import type { SavedGame, Store } from './store.ts';


/** A request the game refuses; `status` is the HTTP status to answer with. */
export class GameError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface GameOptions {
  designFile: string;
  simulator: Simulator;
  metrics: Metrics;
  /** The logs store, which holds the Kubernetes events. */
  events: Metrics;
  store: Store;
  now?: () => number;
  /** Waits; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createGame({ designFile, simulator, metrics, events, store, now = Date.now, sleep = realSleep }: GameOptions) {
  const sources = { metrics, events };
  let saved = store.load();
  // A game whose node is no longer the incident it was (the design changed under it) cannot go on.
  if (saved && situationOf(readDesign(designFile), saved.node)?.index !== saved.step) {
    console.warn(`Ignoring the saved game: ${saved.node} is not incident ${saved.step + 1} of the design.`);
    saved = null;
  }
  let busy = false;
  /** A new run is being written: the generator reports another run, or none, until it is saved. */
  let switching = false;
  /** Counts the runs written, so that an answer about the generator can be recognised as outdated. */
  let switches = 0;
  /** What the player is waiting for while a new run is written. */
  let writing: Game['writing'] = null;
  /** The result of the finished game, kept once it is complete. */
  let told: Debrief | null = null;

  const save = (next: SavedGame) => {
    store.save(next);
    saved = next;
  };

  /** Changes to the simulation take time; a second one must not start meanwhile (a double click, say). */
  async function exclusively<T>(work: () => Promise<T>): Promise<T> {
    if (busy) throw new GameError(409, 'The previous step is still in progress.');
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  }

  async function simulate<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      console.error(error);
      throw new GameError(502, 'The simulation did not respond. Check that it is running, then try again.');
    }
  }

  async function simulationStatus(game: SavedGame): Promise<SimulationStatus> {
    if (switching) return 'ok';
    const before = switches;
    try {
      const health = await simulator.health();
      // A new run begun meanwhile explains whatever the generator said.
      if (switching || switches !== before) return 'ok';
      return health.running && health.runId === game.runId ? 'ok' : 'lost';
    } catch {
      return switching || switches !== before ? 'ok' : 'unreachable';
    }
  }

  /** The game, provided its simulation is still the one it started. */
  async function requireSimulation(game: SavedGame): Promise<void> {
    const status = await simulationStatus(game);
    if (status === 'unreachable') throw new GameError(502, 'The simulation did not respond. Check that it is running, then try again.');
    if (status === 'lost') throw new GameError(409, 'The simulation was restarted, so this game cannot go on. Start a new one.');
  }

  function requireGame(): SavedGame {
    if (!saved) throw new GameError(409, 'No game has been started.');
    return saved;
  }

  /** The open incident. A saved game is only kept while its node is an incident of the design (see the store). */
  const at = (game: SavedGame): Situation => situationOf(readDesign(designFile), game.node)!;

  /** The repairs of the open incident as the player sees them. */
  function listed(game: SavedGame) {
    const situation = at(game);
    const design = readDesign(designFile);
    const { repairs, order } = stories[situation.node];
    return order.map((action, i) => ({ id: `option-${i + 1}`, action, title: repair(design, situation, action).title, description: repairs[action] }));
  }

  /** Starts a new run as the game's, and keeps the game's place meanwhile. */
  async function switchRun(game: SavedGame, run: NewRun): Promise<SavedGame> {
    switching = true;
    switches++;
    try {
      const runId = await simulate(() => simulator.startRun(run));
      const next = { ...game, runId, runs: [...game.runs, { runId, atMs: now() }] };
      save(next);
      return next;
    } finally {
      switching = false;
    }
  }

  const repairOf = (game: SavedGame) => game.repairs.find((r) => r.incidentId === at(game).incidentId);
  const closureOf = (game: SavedGame) => game.closures.find((c) => c.incidentId === at(game).incidentId);
  const recoveryOf = (game: SavedGame) => game.recoveries.find((r) => r.incidentId === at(game).incidentId);

  /** The repair applied to the open incident, as a change of the system. */
  function change(game: SavedGame): Change {
    const { fromNode, toNode, atMs } = repairOf(game)!;
    const { states } = readDesign(designFile).designMeta;
    return { runId: game.runId, prev: states[fromNode], next: states[toNode], appliedAtMs: atMs };
  }

  const assess = (game: SavedGame): Promise<ClosingState> => assessClosing(sources, change(game), now());

  /** The game with its shop working again from a moment: once, and only for a Stable shop. */
  function withRecovery(game: SavedGame, verdict: ClosingState['verdict'], atMs = now()): SavedGame {
    if (verdict !== 'stable' || recoveryOf(game)) return game;
    return { ...game, recoveries: [...game.recoveries, { incidentId: at(game).incidentId, atMs }] };
  }

  /** The game as if no recovery of the open incident had been seen yet. */
  const withoutRecovery = (game: SavedGame): SavedGame => ({ ...game, recoveries: game.recoveries.filter((r) => r.incidentId !== at(game).incidentId) });

  /** Customers notice the recovery when it happens, whether or not the player has closed the incident. */
  async function noticeRecovery(game: SavedGame): Promise<void> {
    if (recoveryOf(game)) return;
    const state = await assess(game).catch(() => null);
    // Something else may have changed the game while the metrics were read.
    if (state?.settled && saved === game) {
      const next = withRecovery(game, state.verdict);
      if (next !== game) save(next);
    }
  }

  function story(game: SavedGame): Incident {
    const { title, summary, impact, affects, reportedBeforeSec, reviews, reviewsAfterRecovery } = stories[game.node];
    // The story runs from its own start, which can lie before the incident was opened. A skip moves the story on, to
    // `SKIP_AFTER_MIN` minutes after the repair.
    const closure = closureOf(game);
    const skippedMs = closure?.how === 'skipped' ? Math.max(0, SKIP_AFTER_MIN * 60_000 - (closure.atMs - repairOf(game)!.atMs)) : 0;
    const openedAtMs = game.openedAtMs[game.step] - at(game).storyAgeAtOpenSec * 1000 - skippedMs;
    const openSec = (now() - openedAtMs) / 1000;
    const minutes = (sec: number) => Math.max(1, Math.round(sec / 60));
    // The complaints go on until the shop works again; other reviews follow that.
    const recovered = recoveryOf(game);
    const recoveredSec = recovered ? (recovered.atMs - openedAtMs) / 1000 : Infinity;
    const arrived = [
      ...reviews.filter((r) => r.atSec <= recoveredSec),
      ...(recovered ? reviewsAfterRecovery.map((r) => ({ ...r, atSec: recoveredSec + r.atSec })) : []),
    ];
    return {
      title,
      summary,
      impact,
      affects,
      reported: `${minutes(openSec + reportedBeforeSec)} min ago`,
      reviews: arrived
        .filter((r) => r.atSec <= openSec)
        .sort((a, b) => b.atSec - a.atSec)
        .map(({ initials, color, rating, atSec, text }) => ({ initials, color, rating, text, minutesAgo: minutes(openSec - atSec) })),
    };
  }

  async function result(game: SavedGame): Promise<Debrief> {
    if (told?.runId === game.runId && told.finishedAtMs === game.finishedAtMs) return told;
    const debrief = await debriefOf(game, readDesign(designFile), metrics);
    // Asked again next time while a number is missing: the metrics may only be away for a moment.
    if (debrief.incidents.every((i) => i.requests)) told = debrief;
    return debrief;
  }

  function present(game: SavedGame, simulation: SimulationStatus, debrief: Debrief | null): Game {
    const { incidentId, node } = at(game);
    const options = game.phase === 'investigating' ? null : listed(game);
    const applied = repairOf(game);
    // A problem reported twice is listed once, where it was last reported.
    const reports = new Map<string, Game['reports'][number]>();
    for (const { incidentId: of, diagnosisId, verdict } of game.reports) {
      if (of !== incidentId) continue;
      reports.delete(diagnosisId);
      reports.set(diagnosisId, { diagnosisId, verdict });
    }
    const closure = closureOf(game);
    return {
      runId: game.runId,
      incidentId,
      incidentNumber: game.step + 1,
      incidentCount: STAGES.length,
      incident: story(game),
      phase: game.phase,
      reports: [...reports.values()],
      options: options && options.map(({ id, title, description }) => ({ id, title, description })),
      appliedOptionId: options?.find((o) => o.action === applied?.action)?.id ?? null,
      recovery: game.phase === 'recovering' || game.phase === 'closed' ? watchOf(node, change(game).prev, change(game).next) : null,
      outcome: game.phase === 'closed' && closure ? { how: closure.how, verdict: closure.verdict, readings: readingsOf(closure.health), next: stories[node].next } : null,
      writing,
      mended: !!recoveryOf(game),
      debrief,
      simulation,
    };
  }

  async function view(): Promise<GameResponse> {
    const asked = saved;
    if (!asked) return { game: null };
    const simulation = await simulationStatus(asked);
    // While a skip writes its history, the new run is not yet something to judge.
    if (asked.phase === 'recovering' && simulation === 'ok' && !writing) await noticeRecovery(asked);
    // The game may have changed meanwhile; what is shown is what is saved now.
    const game = saved!;
    const debrief = game.phase === 'finished' ? await result(game) : null;
    return { game: present(game, game.runId === asked.runId ? simulation : await simulationStatus(game), debrief) };
  }

  return {
    view,

    /** Starts a new game, replacing any game in progress. */
    start: (): Promise<GameResponse> =>
      exclusively(async () => {
        const design = readDesign(designFile);
        const first = situationOf(design, FIRST_NODE)!;
        const runId = await simulate(() => simulator.startRun(openingRun(first, true, design.designMeta.states[FIRST_NODE], seedOf(0))));
        const atMs = now();
        save({
          version: 6, runId, runs: [{ runId, atMs }], startedAtMs: atMs, node: FIRST_NODE, step: 0, phase: 'investigating', openedAtMs: [atMs],
          finishedAtMs: null, reports: [], repairs: [], earlyCalls: [], recoveries: [], closures: [],
        });
        return view();
      }),

    /** Grades a report on the open incident. It counts while the problem is not found; the correct one unlocks the repairs. */
    report(incidentId: string, diagnosisId: string): DiagnosisFeedback {
      const design = readDesign(designFile);
      if (!STAGES.some((s) => s.incidentId === incidentId) || !Object.hasOwn(design.designMeta.diagnosisDefinitions, diagnosisId)) {
        throw new GameError(404, 'Unknown incident or diagnosis.');
      }
      if (!saved || saved.phase === 'finished' || at(saved).incidentId !== incidentId) throw new GameError(409, 'That incident is not open.');
      const feedback = createGrader(designFile)(saved.node, diagnosisId);
      if (!feedback) throw new GameError(404, 'Unknown incident or diagnosis.');
      if (saved.phase === 'investigating') {
        save({
          ...saved,
          phase: feedback.verdict === 'correct' ? 'choosing' : 'investigating',
          reports: [...saved.reports, { incidentId, diagnosisId, verdict: feedback.verdict, atMs: now() }],
        });
      }
      return feedback;
    },

    /** Applies a repair. One whose destination has no content yet leaves the game as it is. */
    act: (optionId: string): Promise<ActionResponse> =>
      exclusively(async () => {
        const game = requireGame();
        if (game.phase !== 'choosing') throw new GameError(409, 'No repair can be applied now.');
        const option = listed(game).find((o) => o.id === optionId);
        if (!option) throw new GameError(400, 'Unknown repair.');
        const design = readDesign(designFile);
        const situation = at(game);
        const { target, state } = repair(design, situation, option.action);
        if (!playable(design, target)) return { applied: false, ...(await view()) };

        await requireSimulation(game);
        await simulate(() => simulator.applyState(state));
        save({
          ...game,
          phase: 'recovering',
          repairs: [...game.repairs, { incidentId: situation.incidentId, action: option.action, fromNode: situation.node, toNode: target, atMs: now() }],
        });
        return { applied: true, ...(await view()) };
      }),

    /** The player closes the incident. The telemetry says whether it can be; trying too early is counted, once per pause. */
    close: (): Promise<CloseResponse> =>
      exclusively(async () => {
        const asked = requireGame();
        if (asked.phase !== 'recovering') throw new GameError(409, 'There is no incident to close now.');
        await requireSimulation(asked);
        let state: ClosingState;
        try {
          state = await assess(asked);
        } catch (error) {
          console.error(error);
          throw new GameError(502, 'The metrics cannot be read. Check that the lab services are running, then try again.');
        }
        // Looking at the game may have recorded the recovery meanwhile.
        const game = requireGame();
        const call = { incidentId: at(game).incidentId, atMs: now() };
        const last = game.earlyCalls[game.earlyCalls.length - 1];
        if (state.canClose) {
          // The incident began before it was opened; its history holds that too.
          const fromMs = game.openedAtMs[game.step] - OPEN_LEAD_MIN * 60_000;
          const closure = { ...call, verdict: state.verdict, health: state.health, how: 'live' as const, runId: game.runId, fromMs };
          save({ ...withRecovery(game, state.verdict), phase: 'closed', closures: [...game.closures, closure] });
        } else if (last?.incidentId !== call.incidentId || call.atMs - last.atMs >= EARLY_CALL_PAUSE_SEC * 1000) {
          save({ ...game, earlyCalls: [...game.earlyCalls, call] });
        }
        const unsettled = state.canClose ? [] : [WAITING[state.waiting!]];
        return { closed: state.canClose, unsettled, ...(await view()) };
      }),

    /**
     * Skips ahead: a new run whose history holds the incident, the repair `SKIP_AFTER_MIN` minutes ago and what came of
     * it, and closes the incident on that. Takes as long as writing the history, about half a minute.
     */
    skip: (): Promise<CloseResponse> =>
      exclusively(async () => {
        const asked = requireGame();
        if (asked.phase !== 'recovering') throw new GameError(409, 'There is no repair to skip ahead from now.');
        await requireSimulation(asked);
        const situation = at(asked);
        const { prev, next } = change(asked);
        writing = 'skip';
        try {
          return await skipAhead(asked, situation, prev, next);
        } finally {
          writing = null;
        }
      }),

    /** From a closed incident: opens the next one on a new run, or finishes the game after the last one. */
    proceed: (): Promise<GameResponse> =>
      exclusively(async () => {
        const game = requireGame();
        if (game.phase !== 'closed') throw new GameError(409, 'The incident is not closed yet.');
        // The node the repair led to: the next incident, or where the game ends.
        const design = readDesign(designFile);
        const next = situationOf(design, repairOf(game)!.toNode);
        if (next) {
          await requireSimulation(game);
          const state = design.designMeta.states[next.node];
          writing = 'next';
          try {
            const moved = await switchRun(game, openingRun(next, false, state, seedOf(game.runs.length)));
            save({ ...moved, node: next.node, step: next.index, phase: 'investigating', openedAtMs: [...game.openedAtMs, now()] });
          } finally {
            writing = null;
          }
        } else {
          save({ ...game, phase: 'finished', finishedAtMs: now() });
        }
        return view();
      }),
  };

  async function skipAhead(asked: SavedGame, situation: Situation, prev: SystemState, next: SystemState): Promise<CloseResponse> {
    const startedMs = now();
    const game = await switchRun(asked, skipRun(situation, situation.index === 0, prev, next, seedOf(asked.runs.length)));
    const skipped: Change = { runId: game.runId, prev, next, appliedAtMs: startedMs - SKIP_AFTER_MIN * 60_000 };
    const state = await assessSkipped(sources, skipped, now, sleep);
    if (!state) throw new GameError(502, 'The metrics cannot be read. Check that the lab services are running, then try again.');

    const closure = {
      incidentId: situation.incidentId,
      atMs: now(),
      verdict: state.verdict,
      health: state.health,
      how: 'skipped' as const,
      runId: game.runId,
      fromMs: skipped.appliedAtMs - SKIP_INCIDENT_MIN * 60_000,
    };
    // The story shows the shop working again a few minutes after the repair, as its history does.
    const told = withRecovery(withoutRecovery(game), state.verdict, skipped.appliedAtMs + SKIP_RECOVERY_MIN * 60_000);
    // What `view` shows from here on is no longer being written.
    writing = null;
    save({ ...told, phase: 'closed', closures: [...game.closures, closure] });
    return { closed: true, unsettled: [], ...(await view()) };
  }
}

export type GameEngine = ReturnType<typeof createGame>;
