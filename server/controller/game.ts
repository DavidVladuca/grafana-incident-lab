// The game: one session at a time, walking the incident tree. No HTTP here; the simulator client, the clock and
// the sleep function are injected so the whole flow can be tested with a fake simulator.
//
// State changes come from applyAction and health from score(); the tree is used only as the script: which four
// choices a node offers, where each leads, and the diagnosis answer key. Nothing here reads a state or a health
// from the tree.

import { INITIAL_STATE, type PresetName, type SystemState } from '../../src/sim/contract.ts';
import { ACTIONS, actionForTitle, applyAction, type ActionId } from '../../src/sim/actions.ts';
import { FEEDBACK, buildAnswerKey, catalogNames, isCatalogName, newDiagnosisRecord, recordDiagnosis, type AnswerKey, type DiagnosisRecord, type Verdict } from '../../src/sim/diagnosis.ts';
import { SEVERITY_NAMES, score, type Issue } from '../../src/sim/scoring.ts';
import type { DesignTree, TreeNode } from '../../src/sim/tree.ts';
import { BACKFILL_MINUTES, type Timing } from './config.ts';
import type { SimClient } from './sim-client.ts';

import type { GameView, Phase, PlayerVerdict, Report } from '../../src/sim/api-types.ts';

export type { Phase, PlayerVerdict };
const PLAYER_VERDICT: Record<Verdict, PlayerVerdict> = { primary: 'primary', 'true-secondary': 'real-not-root', wrong: 'wrong' };

export class GameError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface IncidentLog {
  number: number;
  nodeId: string;
  key: AnswerKey;
  record: DiagnosisRecord;
  feedback: { diagnosis: string; verdict: PlayerVerdict; message: string }[];
  chosen: { title: string; actionId: ActionId } | null;
}

interface Session {
  id: string;
  token: number;
  runId: string;
  state: SystemState;
  incident: number;
  nodeId: string;
  phase: Phase;
  phaseEndsAtMs: number | null;
  error: string | null;
  incidents: IncidentLog[];
  startedAtMs: number;
}

export interface GameDeps {
  tree: DesignTree;
  sim: SimClient;
  timing: Timing;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

export class Game {
  private readonly tree: DesignTree;
  private readonly sim: SimClient;
  private readonly timing: Timing;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly keys = new Map<string, AnswerKey>();
  private session: Session | null = null;
  private counter = 0;

  constructor(deps: GameDeps) {
    this.tree = deps.tree;
    this.sim = deps.sim;
    this.timing = deps.timing;
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? defaultSleep;
    for (const node of Object.values(deps.tree.nodes)) {
      if (node.choices.length === 0) continue;
      const { key } = buildAnswerKey(node, deps.tree.designMeta.diagnosisCatalog);
      if (key.primary.length === 0) throw new Error(`no primary diagnosis found for ${node.id}`);
      this.keys.set(node.id, key);
      for (const c of node.choices) actionForTitle(c.title); // fail at startup, not mid-game
    }
  }

  private node(id: string): TreeNode {
    const n = this.tree.nodes[id];
    if (!n) throw new Error(`missing node ${id}`);
    return n;
  }

  private current(): Session {
    if (!this.session) throw new GameError(409, 'no game is running; POST /game/start first');
    return this.session;
  }

  private log(s: Session): IncidentLog {
    return s.incidents[s.incidents.length - 1]!;
  }

  private openIncident(s: Session, nodeId: string, number: number): void {
    s.nodeId = nodeId;
    s.incident = number;
    s.phase = 'diagnosing';
    s.phaseEndsAtMs = null;
    s.incidents.push({ number, nodeId, key: this.keys.get(nodeId)!, record: newDiagnosisRecord(), feedback: [], chosen: null });
  }

  // ------------------------------------------------------------------ commands

  async start(seed?: number | string): Promise<void> {
    if (this.session) this.session.token = -1; // cancel timers of the game being replaced
    const token = ++this.counter;
    const run = await this.sim.startRun({ ...(seed !== undefined ? { seed } : {}), state: INITIAL_STATE, scenario: 'incident-1', backfillMinutes: BACKFILL_MINUTES });
    const session: Session = {
      id: `g-${token}-${this.now().toString(36)}`,
      token,
      runId: run.runId,
      state: { ...INITIAL_STATE },
      incident: 1,
      nodeId: 'n-root',
      phase: 'diagnosing',
      phaseEndsAtMs: null,
      error: null,
      incidents: [],
      startedAtMs: this.now(),
    };
    this.session = session;
    this.openIncident(session, 'n-root', 1);
    // A backend that has to get the run ready first (the real one warms up before the incident exists) is waited for; the generator is ready at once.
    const first = await this.sim.status().catch(() => null);
    if (first && first.ready === false) {
      session.phase = 'preparing';
      session.phaseEndsAtMs = first.readyAt ? Date.parse(first.readyAt) : null;
      void this.prepare(session);
    }
  }

  private async prepare(s: Session): Promise<void> {
    try {
      for (;;) {
        await this.sleep(this.timing.settlePollMs);
        if (!this.alive(s)) return;
        const st = await this.sim.status();
        if (st.failed) throw new Error(st.failed);
        if (st.ready !== false) break;
        if (st.readyAt) s.phaseEndsAtMs = Date.parse(st.readyAt);
      }
      s.phase = 'diagnosing';
      s.phaseEndsAtMs = null;
    } catch (e) {
      if (!this.alive(s)) return;
      s.phase = 'error';
      s.error = (e as Error).message;
    }
  }

  async stop(): Promise<void> {
    if (this.session) this.session.token = -1;
    this.session = null;
    await this.sim.stop().catch(() => undefined);
  }

  diagnose(name: unknown): { verdict: PlayerVerdict; message: string; solved: boolean } {
    const s = this.current();
    if (s.phase !== 'diagnosing' && s.phase !== 'choosing') throw new GameError(409, 'there is no open diagnosis right now');
    if (typeof name !== 'string' || !isCatalogName(this.tree.designMeta.diagnosisCatalog, name)) throw new GameError(400, 'diagnosis must be one of the catalog entries (see GET /game, "catalog")');
    const log = this.log(s);
    const { record, verdict } = recordDiagnosis(log.record, log.key, name);
    if (record === log.record) return { verdict: PLAYER_VERDICT[verdict], message: 'This incident is already diagnosed.', solved: true };
    log.record = record;
    const entry = { diagnosis: name, verdict: PLAYER_VERDICT[verdict], message: FEEDBACK[verdict] };
    log.feedback.push(entry);
    if (record.solved) s.phase = 'choosing';
    return { verdict: entry.verdict, message: entry.message, solved: record.solved };
  }

  /** Apply the chosen action, push the new state to the simulator and start the timeline that follows. */
  async act(choiceId: unknown): Promise<void> {
    const s = this.current();
    if (s.phase === 'diagnosing') throw new GameError(409, 'diagnose the incident first: the actions unlock when the root cause is found');
    if (s.phase !== 'choosing') throw new GameError(409, `an action cannot be taken in phase "${s.phase}"`);
    const node = this.node(s.nodeId);
    const index = typeof choiceId === 'string' ? /^c([1-4])$/.exec(choiceId)?.[1] : undefined;
    const choice = index ? node.choices[Number(index) - 1] : undefined;
    if (!choice) throw new GameError(400, 'choice must be one of the offered choice ids (c1..c4)');
    const actionId = actionForTitle(choice.title);
    const next = applyAction(s.state, actionId);
    s.phase = 'settling';
    try {
      await this.sim.putState(next);
    } catch (e) {
      s.phase = 'choosing';
      throw new GameError(502, (e as Error).message);
    }
    s.state = next;
    this.log(s).chosen = { title: choice.title, actionId };
    void this.afterAction(s, choice.target);
  }

  // ------------------------------------------------------------------ timeline

  private alive(s: Session): boolean {
    return this.session === s && s.token > 0;
  }

  private async afterAction(s: Session, targetNode: string): Promise<void> {
    try {
      await this.settle(s);
      if (!this.alive(s)) return;
      await this.timed(s, 'holding', this.timing.holdAfterSettleMs);
      if (!this.alive(s)) return;
      if (s.incident < 3) {
        await this.sim.setPreset(`incident-${s.incident + 1}` as PresetName);
        this.openIncident(s, targetNode, s.incident + 1);
        return;
      }
      await this.sim.setPreset('verification');
      await this.timed(s, 'verification', this.timing.verificationMs);
      if (!this.alive(s)) return;
      await this.sim.setPreset('recurrence');
      await this.timed(s, 'recurrence', this.timing.recurrenceMs);
      if (!this.alive(s)) return;
      s.phase = 'finished';
      s.phaseEndsAtMs = null;
    } catch (e) {
      if (!this.alive(s)) return;
      s.phase = 'error';
      s.error = (e as Error).message;
    }
  }

  private async settle(s: Session): Promise<void> {
    s.phase = 'settling';
    s.phaseEndsAtMs = null;
    const deadline = this.now() + this.timing.settleTimeoutMs;
    for (;;) {
      if ((await this.sim.status()).settled) return;
      if (!this.alive(s) || this.now() >= deadline) return;
      await this.sleep(this.timing.settlePollMs);
      if (!this.alive(s)) return;
    }
  }

  private async timed(s: Session, phase: Phase, ms: number): Promise<void> {
    s.phase = phase;
    s.phaseEndsAtMs = this.now() + ms;
    if (ms > 0) await this.sleep(ms);
  }

  // ------------------------------------------------------------------ views (the only things the API returns)

  /** Everything a player may see while the game runs. No answer keys, health, tiers or design notes. */
  view(): GameView {
    const s = this.session;
    if (!s) return { running: false, phase: null, runId: null };
    const node = this.node(s.nodeId);
    const log = this.log(s);
    return {
      running: true,
      gameId: s.id,
      runId: s.runId,
      phase: s.phase,
      phaseEndsAt: s.phaseEndsAtMs === null ? null : new Date(s.phaseEndsAtMs).toISOString(),
      error: s.error,
      incident: { number: s.incident },
      catalog: this.tree.designMeta.diagnosisCatalog,
      diagnosis: { attempts: log.record.attempts, solved: log.record.solved, feedback: log.feedback.map((f) => ({ ...f })) },
      choices: s.phase === 'choosing' ? node.choices.map((c, i) => ({ id: `c${i + 1}`, title: c.title })) : null,
      report: s.phase === 'finished' ? { available: true as const } : null,
    };
  }

  /** The runId of the running game, or null. */
  runId(): string | null {
    return this.session?.runId ?? null;
  }

  /** The final report. Only available when the game is over; this is where the answers and the health tier appear. */
  report(): Report {
    const s = this.current();
    if (s.phase !== 'finished') throw new GameError(409, 'the report is available when the game is over');
    const result = score(s.state);
    const issue = (i: Issue): Report['verification'][number] => ({ id: i.id, label: i.label, severity: SEVERITY_NAMES[i.severity] });
    return {
      gameId: s.id,
      runId: s.runId,
      health: result.tier,
      verification: result.V.map(issue),
      recurrence: result.R.map(issue),
      finalState: s.state,
      incidents: s.incidents.map((l) => ({
        number: l.number,
        name: this.tree.events[l.number - 1]?.name ?? `Incident ${l.number}`,
        diagnosis: {
          attempts: l.record.attempts,
          firstTry: l.record.firstTry,
          solvedWith: l.record.solvedWith,
          secondariesFound: l.record.secondariesFound,
          rootCause: l.key.primary,
          trueSecondaries: l.key.secondary,
        },
        action: l.chosen ? { title: l.chosen.title, actionId: l.chosen.actionId, summary: ACTIONS[l.chosen.actionId].title } : null,
      })),
      totals: {
        attempts: s.incidents.reduce((n, l) => n + l.record.attempts, 0),
        firstTrySuccesses: s.incidents.filter((l) => l.record.firstTry).length,
        secondariesFound: s.incidents.reduce((n, l) => n + l.record.secondariesFound.length, 0),
      },
      durationSec: Math.round((this.now() - s.startedAtMs) / 1000),
    };
  }

  catalog(): string[] {
    return catalogNames(this.tree.designMeta.diagnosisCatalog);
  }
}
