// Runs a game: which incident is open (a node of the design tree), what the player has reported, which repair was
// applied, and the changes this makes to the running simulation. Each repair leads to the node its choice targets; a
// repair can be applied once that node has its content (content.ts, playable). Per incident: investigating -> (correct report) choosing -> (repair) recovering ->
// closed -> (continue) the next incident; continuing after the last one finishes the game. A recovering incident is
// closed live, once the change is in effect and the signals have settled (or the longest wait is over), or by skipping
// ahead. Either way it closes with the verdict agreed for the repair, on the 15 minutes after it: unless the player has
// watched that long, they are written as a new run whose history holds the repair's aftermath. Every incident opens on a
// new run as well.
import type { DiagnosisFeedback } from '../../src/game/diagnose.ts';
import { EARLY_CALL_PAUSE_SEC, type ActionResponse, type CloseResponse, type Debrief, type Game, type GameResponse, type Incident, type ShopReading, type SimulationStatus } from '../../src/game/session.ts';
import { assessClosing, INGEST_MS, MAX_WAIT_SEC, readingsOf, readWritten, WAITING, type ClosingState } from './closing.ts';
import { playable, stories, watchOf } from './content.ts';
import { debriefOf } from './debrief.ts';
import type { Change } from './effects.ts';
import { agreedVerdict } from './expected.ts';
import { NO_HEALTH, readWindow, type Health } from './health.ts';
import { GAME_SEED, OPEN_LEAD_MIN, openingRun, seedOf, SKIP_AFTER_MIN, SKIP_INCIDENT_MIN, SKIP_RECOVERY_MIN, skipRun } from './history.ts';
import { createGrader } from './grade.ts';
import type { Metrics, RouteMetrics } from './metrics.ts';
import { readShop } from './shop.ts';
import { FIRST_NODE, readDesign, repair, situationOf, STAGES, type Situation } from './path.ts';
import type { NewRun, Simulator } from './simulator.ts';
import type { SavedGame, Store } from './store.ts';


/** Readings of the telemetry are shared between the tabs that ask within this long. */
const SHARED_MS = 2_500;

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
  metrics: Metrics & RouteMetrics;
  /** The logs store, which holds the Kubernetes events. */
  events: Metrics;
  store: Store;
  now?: () => number;
  /** The seed every run of a game derives its own from; the all-paths test tries others. */
  seed?: number | string;
  /** Waits; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createGame({ designFile, simulator, metrics, events, store, now = Date.now, seed = GAME_SEED, sleep = realSleep }: GameOptions) {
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

  /** The verdict agreed for the open incident's repair. A repair is only applied when there is one. */
  function verdictFor(game: SavedGame) {
    const { fromNode, action } = repairOf(game)!;
    return agreedVerdict(fromNode, action)!;
  }

  /** The game with its shop working again from a moment: once, and only after a repair whose verdict is Stable. */
  function withRecovery(game: SavedGame, atMs: number): SavedGame {
    if (verdictFor(game) !== 'stable' || recoveryOf(game)) return game;
    return { ...game, recoveries: [...game.recoveries, { incidentId: at(game).incidentId, atMs }] };
  }

  /** The game as if no recovery of the open incident had been seen yet. */
  const withoutRecovery = (game: SavedGame): SavedGame => ({ ...game, recoveries: game.recoveries.filter((r) => r.incidentId !== at(game).incidentId) });

  /** Reads once per key and moment, however many tabs ask; null when the telemetry cannot be read. */
  function shared<T>(read: (key: string) => Promise<T>) {
    let last: { key: string; atMs: number; value: Promise<T | null> } | null = null;
    return (key: string): Promise<T | null> => {
      if (!last || last.key !== key || now() - last.atMs >= SHARED_MS) {
        const value = read(key).catch((error: unknown) => (console.error(error), null));
        last = { key, atMs: now(), value };
      }
      return last.value;
    };
  }

  const shopOfRun = shared<ShopReading>((runId) => readShop(metrics, runId, now()));
  /** Keyed by the run and its repair, so a new one is judged at once. */
  const judged = shared<ClosingState>(() => assess(saved!));

  /** Customers notice the recovery when it happens, whether or not the player has closed the incident. */
  async function noticeRecovery(game: SavedGame): Promise<void> {
    if (recoveryOf(game) || verdictFor(game) !== 'stable') return;
    const state = await judged(`${game.runId} ${repairOf(game)!.atMs}`);
    // Something else may have changed the game while the metrics were read.
    if (state?.settled && saved === game) save(withRecovery(game, now()));
  }

  function story(game: SavedGame): Incident {
    const { title, summary, impact, affects, reportedBeforeSec, reviews, reviewsAfterRecovery } = stories[game.node];
    // The story runs from its own start, which can lie before the incident was opened. Closing moves the story on, to
    // `SKIP_AFTER_MIN` minutes after the repair at least.
    const closure = closureOf(game);
    const skippedMs = closure ? Math.max(0, SKIP_AFTER_MIN * 60_000 - (closure.atMs - repairOf(game)!.atMs)) : 0;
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

  function present(game: SavedGame, simulation: SimulationStatus, debrief: Debrief | null, shop: ShopReading | null, writingProgress: number | null): Game {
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
      writingProgress,
      mended: !!recoveryOf(game),
      shop,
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
    const status = game.runId === asked.runId ? simulation : await simulationStatus(game);
    // The shop shows the live run as it is; there is none to show while a new one is written, or after the end.
    const shop = game.phase !== 'finished' && status === 'ok' && !writing ? await shopOfRun(game.runId) : null;
    const debrief = game.phase === 'finished' ? await result(game) : null;
    // How far the generator has got with the history being written; unknown when it cannot say.
    const writingProgress = writing ? await simulator.progress().catch(() => null) : null;
    return { game: present(game, status, debrief, shop, writingProgress) };
  }

  return {
    view,

    /** Starts a new game, replacing any game in progress. */
    start: (): Promise<GameResponse> =>
      exclusively(async () => {
        const design = readDesign(designFile);
        const first = situationOf(design, FIRST_NODE)!;
        const runId = await simulate(() => simulator.startRun(openingRun(first, true, design.designMeta.states[FIRST_NODE], seedOf(0, seed))));
        const atMs = now();
        save({
          version: 7, runId, runs: [{ runId, atMs }], startedAtMs: atMs, node: FIRST_NODE, step: 0, phase: 'investigating', openedAtMs: [atMs],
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
        if (!playable(design, target) || !agreedVerdict(situation.node, option.action)) return { applied: false, ...(await view()) };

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
        let state: ClosingState | null = null;
        try {
          state = await assess(asked);
        } catch (error) {
          console.error(error);
          // After the longest wait the incident can be closed whatever the telemetry does.
          if (now() - repairOf(asked)!.atMs < MAX_WAIT_SEC * 1000) {
            throw new GameError(502, 'The metrics cannot be read. Check that the lab services are running, then try again.');
          }
        }
        // Looking at the game may have recorded the recovery meanwhile.
        const game = requireGame();
        const call = { incidentId: at(game).incidentId, atMs: now() };
        if (state && !state.canClose) {
          const last = game.earlyCalls[game.earlyCalls.length - 1];
          if (last?.incidentId !== call.incidentId || call.atMs - last.atMs >= EARLY_CALL_PAUSE_SEC * 1000) save({ ...game, earlyCalls: [...game.earlyCalls, call] });
          return { closed: false, unsettled: [WAITING[state.waiting!]], ...(await view()) };
        }
        const applied = repairOf(game)!;
        // Unless the live run already holds the whole window, the rest of it is written, as a skip writes it.
        if (call.atMs - applied.atMs < SKIP_AFTER_MIN * 60_000 + INGEST_MS) return writeAftermath(game, 'live', call.atMs);
        const health = await readWindow(metrics, game.runId, applied.atMs).then(
          (r) => r.health,
          (error: unknown) => (console.error(error), NO_HEALTH),
        );
        // The incident began before it was opened; its history holds that too.
        const fromMs = game.openedAtMs[game.step] - OPEN_LEAD_MIN * 60_000;
        save(closed(withRecovery(game, applied.atMs + SKIP_RECOVERY_MIN * 60_000), { atMs: call.atMs, health, how: 'live', fromMs }));
        return { closed: true, unsettled: [], ...(await view()) };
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
        return writeAftermath(asked, 'skipped');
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
            const moved = await switchRun(game, openingRun(next, false, state, seedOf(game.runs.length, seed)));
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

  /** The game with its open incident closed, on the verdict agreed for its repair. */
  function closed(game: SavedGame, how: { atMs: number; health: Health; how: 'live' | 'skipped'; fromMs: number }): SavedGame {
    const closure = { incidentId: at(game).incidentId, verdict: verdictFor(game), runId: game.runId, ...how };
    return { ...game, phase: 'closed', closures: [...game.closures, closure] };
  }

  /**
   * Closes the incident on a new run whose history holds the incident, the repair `SKIP_AFTER_MIN` minutes ago and what
   * came of it. Takes as long as writing the history, about half a minute. A live close is dated to the player's call, a
   * skip to the moment its history is there.
   */
  async function writeAftermath(asked: SavedGame, how: 'live' | 'skipped', calledAtMs?: number): Promise<CloseResponse> {
    const situation = at(asked);
    const { prev, next } = change(asked);
    writing = how === 'live' ? 'verdict' : 'skip';
    try {
      const startedMs = now();
      const game = await switchRun(asked, skipRun(situation, situation.index === 0, prev, next, seedOf(asked.runs.length, seed)));
      const appliedAtMs = startedMs - SKIP_AFTER_MIN * 60_000;
      const health = await readWritten(metrics, game.runId, appliedAtMs, sleep);
      // The story shows the shop working again a few minutes after the repair, as its history does.
      const told = withRecovery(withoutRecovery(game), appliedAtMs + SKIP_RECOVERY_MIN * 60_000);
      // What `view` shows from here on is no longer being written.
      writing = null;
      save(closed(told, { atMs: calledAtMs ?? now(), health, how, fromMs: appliedAtMs - SKIP_INCIDENT_MIN * 60_000 }));
      return { closed: true, unsettled: [], ...(await view()) };
    } finally {
      writing = null;
    }
  }
}

export type GameEngine = ReturnType<typeof createGame>;
