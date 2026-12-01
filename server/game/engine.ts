// Runs a game: which incident is open, what the player has reported, which repair was applied, and the changes this
// makes to the running simulation. Per incident: investigating -> (correct report) choosing -> (repair) recovering ->
// (closed, once the change is in effect and the signals have settled, or the longest wait is over) closed ->
// (continue) the next incident; continuing after the last one finishes the game.
import type { DiagnosisFeedback } from '../../src/game/diagnose.ts';
import { EARLY_CALL_PAUSE_SEC, type ActionResponse, type CloseResponse, type Debrief, type Game, type GameResponse, type Incident, type SimulationStatus } from '../../src/game/session.ts';
import { assessClosing, readingsOf, WAITING, type ClosingState } from './closing.ts';
import { stories, watchOf } from './content.ts';
import { debriefOf } from './debrief.ts';
import type { Change } from './effects.ts';
import { createGrader } from './grade.ts';
import type { Metrics } from './metrics.ts';
import { BUILT_ACTION, PATH, readDesign, repair } from './path.ts';
import type { Simulator } from './simulator.ts';
import type { SavedGame, Store } from './store.ts';

/**
 * Every game is the same run: a fixed seed, with the first problem already a few minutes old. Old enough that both pods
 * have run out of memory once, so a player who is quick finds the evidence there (test/lab/game.test.ts checks it).
 */
export const GAME_RUN = { seed: 42, backfillMinutes: 20, leadMinutes: 6 };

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
}

export function createGame({ designFile, simulator, metrics, events, store, now = Date.now }: GameOptions) {
  const sources = { metrics, events };
  let saved = store.load();
  let busy = false;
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
    try {
      const health = await simulator.health();
      return health.running && health.runId === game.runId ? 'ok' : 'lost';
    } catch {
      return 'unreachable';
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

  /** The repairs of the open incident as the player sees them. */
  function listed(game: SavedGame) {
    const step = PATH[game.step];
    const design = readDesign(designFile);
    const { repairs } = stories[step.incidentId];
    return step.order.map((action, i) => ({ id: `option-${i + 1}`, action, title: repair(design, step, action).title, description: repairs[action] }));
  }

  const repairOf = (game: SavedGame) => game.repairs.find((r) => r.incidentId === PATH[game.step].incidentId);
  const closureOf = (game: SavedGame) => game.closures.find((c) => c.incidentId === PATH[game.step].incidentId);
  const recoveryOf = (game: SavedGame) => game.recoveries.find((r) => r.incidentId === PATH[game.step].incidentId);

  /** The repair applied to the open incident, as a change of the system. */
  function change(game: SavedGame): Change {
    const { fromNode, toNode, atMs } = repairOf(game)!;
    const { states } = readDesign(designFile).designMeta;
    return { runId: game.runId, prev: states[fromNode], next: states[toNode], appliedAtMs: atMs };
  }

  const assess = (game: SavedGame): Promise<ClosingState> => assessClosing(sources, change(game), now());

  /** The game with its shop working again from now: once, and only for a Stable shop. */
  function withRecovery(game: SavedGame, verdict: ClosingState['verdict']): SavedGame {
    if (verdict !== 'stable' || recoveryOf(game)) return game;
    return { ...game, recoveries: [...game.recoveries, { incidentId: PATH[game.step].incidentId, atMs: now() }] };
  }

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
    const { title, summary, impact, affects, reportedBeforeSec, reviews, reviewsAfterRecovery } = stories[PATH[game.step].incidentId];
    const openedAtMs = game.openedAtMs[game.step];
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
    const { incidentId } = PATH[game.step];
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
      incidentCount: PATH.length,
      incident: story(game),
      phase: game.phase,
      reports: [...reports.values()],
      options: options && options.map(({ id, title, description }) => ({ id, title, description })),
      appliedOptionId: options?.find((o) => o.action === applied?.action)?.id ?? null,
      recovery: game.phase === 'recovering' || game.phase === 'closed' ? watchOf(incidentId, change(game).prev, change(game).next) : null,
      outcome: game.phase === 'closed' && closure ? { verdict: closure.verdict, readings: readingsOf(closure.health), next: stories[incidentId].next } : null,
      mended: !!recoveryOf(game),
      debrief,
      simulation,
    };
  }

  async function view(): Promise<GameResponse> {
    const asked = saved;
    if (!asked) return { game: null };
    const simulation = await simulationStatus(asked);
    if (asked.phase === 'recovering' && simulation === 'ok') await noticeRecovery(asked);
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
        const first = PATH[0];
        const state = readDesign(designFile).designMeta.states[first.node];
        const runId = await simulate(() => simulator.startRun({ ...GAME_RUN, state, scenario: first.scenario }));
        const atMs = now();
        save({
          version: 4, runId, startedAtMs: atMs, step: 0, phase: 'investigating', openedAtMs: [atMs], finishedAtMs: null,
          reports: [], repairs: [], earlyCalls: [], recoveries: [], closures: [],
        });
        return view();
      }),

    /** Grades a report on the open incident. It counts while the problem is not found; the correct one unlocks the repairs. */
    report(incidentId: string, diagnosisId: string): DiagnosisFeedback {
      const feedback = createGrader(designFile)(incidentId, diagnosisId);
      if (!feedback) throw new GameError(404, 'Unknown incident or diagnosis.');
      if (!saved || saved.phase === 'finished' || PATH[saved.step].incidentId !== incidentId) throw new GameError(409, 'That incident is not open.');
      if (saved.phase === 'investigating') {
        save({
          ...saved,
          phase: feedback.verdict === 'correct' ? 'choosing' : 'investigating',
          reports: [...saved.reports, { incidentId, diagnosisId, verdict: feedback.verdict, atMs: now() }],
        });
      }
      return feedback;
    },

    /** Applies a repair. Only one repair per incident does something so far; the others leave the game as it is. */
    act: (optionId: string): Promise<ActionResponse> =>
      exclusively(async () => {
        const game = requireGame();
        if (game.phase !== 'choosing') throw new GameError(409, 'No repair can be applied now.');
        const option = listed(game).find((o) => o.id === optionId);
        if (!option) throw new GameError(400, 'Unknown repair.');
        if (option.action !== BUILT_ACTION) return { applied: false, ...(await view()) };

        const step = PATH[game.step];
        const { target, state } = repair(readDesign(designFile), step, option.action);
        await requireSimulation(game);
        await simulate(() => simulator.applyState(state));
        save({
          ...game,
          phase: 'recovering',
          repairs: [...game.repairs, { incidentId: step.incidentId, action: option.action, fromNode: step.node, toNode: target, atMs: now() }],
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
        const call = { incidentId: PATH[game.step].incidentId, atMs: now() };
        const last = game.earlyCalls[game.earlyCalls.length - 1];
        if (state.canClose) {
          const closure = { ...call, verdict: state.verdict, health: state.health };
          save({ ...withRecovery(game, state.verdict), phase: 'closed', closures: [...game.closures, closure] });
        } else if (last?.incidentId !== call.incidentId || call.atMs - last.atMs >= EARLY_CALL_PAUSE_SEC * 1000) {
          save({ ...game, earlyCalls: [...game.earlyCalls, call] });
        }
        const unsettled = state.canClose ? [] : [WAITING[state.waiting!]];
        return { closed: state.canClose, unsettled, ...(await view()) };
      }),

    /** From a closed incident: opens the next one, or finishes the game after the last one. */
    proceed: (): Promise<GameResponse> =>
      exclusively(async () => {
        const game = requireGame();
        if (game.phase !== 'closed') throw new GameError(409, 'The incident is not closed yet.');
        const next = PATH[game.step + 1];
        if (next) {
          await requireSimulation(game);
          await simulate(() => simulator.applyScenario(next.scenario));
          save({ ...game, step: game.step + 1, phase: 'investigating', openedAtMs: [...game.openedAtMs, now()] });
        } else {
          save({ ...game, phase: 'finished', finishedAtMs: now() });
        }
        return view();
      }),
  };
}

export type GameEngine = ReturnType<typeof createGame>;
