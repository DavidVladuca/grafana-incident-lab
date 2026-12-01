// Owns the current Engine and the real-time loop around it; starts runs (with backfill).

import { INITIAL_STATE, presetScenario, validateScenario, validateState, type Scenario, type SystemState, type Validation } from '../../src/sim/contract.ts';
import { CAL } from './calibration.ts';
import { Engine } from './engine.ts';
import { Exporter } from './emit/exporter.ts';
import { DEFAULT_CONTEXT } from './emit/otlp.ts';
import type { Sink } from './emit/types.ts';
import { RealClock, type Clock } from './util/clock.ts';

export const MAX_BACKFILL_MIN = 25; // Prometheus accepts out-of-order samples up to 30 minutes old

export interface RunnerOptions {
  endpoint: string;
  clock?: Clock;
  defaults?: { state?: SystemState; scenario?: Scenario; backfillMinutes?: number };
  /** Override the sink (tests). */
  sink?: Sink;
}

/** The state the system was in before the run's starting state is rolled out: the previous release, healthy. */
export function previousState(start: SystemState): SystemState {
  return { ...start, release: 'legacy', memoryLeak: false };
}

/** A change in a run's history: `atMinutesAgo` minutes before now, the system state, the scenario or both change. */
export interface HistoryStep {
  atMinutesAgo: number;
  state?: SystemState;
  scenario?: Scenario;
}

function scenarioOf(input: unknown, errors: string[], where: string): Scenario | undefined {
  if (typeof input === 'string') {
    const s = presetScenario(input);
    if (!s) errors.push(`${where}: unknown preset "${input}"`);
    return s ?? undefined;
  }
  const v = validateScenario(input);
  if (v.ok) return v.value;
  errors.push(...v.errors.map((e) => `${where}: ${e}`));
  return undefined;
}

/** The steps of a history, oldest first. Each changes something, at a distinct time inside the backfill. */
function stepsOf(input: unknown, backfillMin: number, errors: string[]): HistoryStep[] {
  if (!Array.isArray(input) || input.length === 0) {
    errors.push('steps must be a non-empty list');
    return [];
  }
  const steps: HistoryStep[] = [];
  input.forEach((raw: unknown, i) => {
    const where = `steps[${i}]`;
    const s = raw as Record<string, unknown> | null;
    if (!s || typeof s !== 'object') return void errors.push(`${where} must be an object`);
    const at = s.atMinutesAgo;
    if (typeof at !== 'number' || !(at > 0 && at <= backfillMin)) errors.push(`${where}.atMinutesAgo must be a number in (0, backfillMinutes]`);
    const step: HistoryStep = { atMinutesAgo: at as number };
    if (s.state !== undefined) {
      const v = validateState(s.state);
      if (v.ok) step.state = v.value;
      else errors.push(...v.errors.map((e) => `${where}.state: ${e}`));
    }
    if (s.scenario !== undefined) step.scenario = scenarioOf(s.scenario, errors, `${where}.scenario`);
    if (s.state === undefined && s.scenario === undefined) errors.push(`${where} changes nothing: give a state, a scenario or both`);
    if (i > 0 && typeof at === 'number' && !(at < steps[i - 1].atMinutesAgo)) errors.push(`${where}.atMinutesAgo must be less than the step before`);
    steps.push(step);
  });
  return steps;
}

export function newRunId(nowMs: number): string {
  const d = new Date(nowMs);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `r-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

export class Runner {
  engine: Engine | null = null;
  readonly exporter: Exporter;
  private clock: Clock;
  private sink: Sink;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** The history being written: how far it must go, and the engine that goes there. */
  private writing: { engine: Engine; fromMs: number; toMs: number } | null = null;
  private currentRunId = 'none';
  private defaults: NonNullable<RunnerOptions['defaults']>;

  constructor(opts: RunnerOptions) {
    this.clock = opts.clock ?? new RealClock();
    this.exporter = new Exporter({ endpoint: opts.endpoint, context: () => ({ runId: this.currentRunId, ...DEFAULT_CONTEXT }) });
    this.sink = opts.sink ?? this.exporter;
    this.defaults = opts.defaults ?? {};
  }

  nowMs(): number {
    return this.clock.now();
  }

  loopRunning(): boolean {
    return this.timer !== null;
  }

  /** How far the history of a run being started has got, from 0 to 1; null when none is being written. */
  writingProgress(): number | null {
    const w = this.writing;
    if (!w) return null;
    return Math.min(1, Math.max(0, (w.engine.lastTickEnd - w.fromMs) / Math.max(1, w.toMs - w.fromMs)));
  }

  /**
   * Start a new run. Body: { seed?, state?, scenario?, backfillMinutes?, leadMinutes?, steps?, runId? }.
   * `leadMinutes` is the part of the backfill that already runs the starting state, so a fault that builds up
   * slowly is visible from the first moment; before it the history runs the previous release at baseline traffic.
   * `steps` instead writes a history of several changes: it starts with `state` and `scenario` as given, and each
   * step changes them `atMinutesAgo` minutes before now (the game's time skip).
   */
  async start(body: Record<string, unknown>): Promise<Validation<Record<string, unknown>>> {
    const errors: string[] = [];
    let state = this.defaults.state ?? INITIAL_STATE;
    if (body.state !== undefined) {
      const v = validateState(body.state);
      if (v.ok) state = v.value;
      else errors.push(...v.errors.map((e) => `state: ${e}`));
    }
    let scenario = this.defaults.scenario ?? presetScenario('incident-1')!;
    if (body.scenario !== undefined) scenario = scenarioOf(body.scenario, errors, 'scenario') ?? scenario;
    const bf = body.backfillMinutes ?? this.defaults.backfillMinutes ?? 20;
    if (typeof bf !== 'number' || !(bf >= 0 && bf <= MAX_BACKFILL_MIN)) errors.push(`backfillMinutes must be a number between 0 and ${MAX_BACKFILL_MIN}`);
    const lead = body.leadMinutes ?? 0;
    if (typeof lead !== 'number' || !(lead >= 0 && lead <= (typeof bf === 'number' ? bf : 0))) errors.push('leadMinutes must be a number between 0 and backfillMinutes');
    if (body.seed !== undefined && typeof body.seed !== 'number' && typeof body.seed !== 'string') errors.push('seed must be a number or a string');
    let steps: HistoryStep[] | null = null;
    if (body.steps !== undefined) {
      if (body.leadMinutes !== undefined) errors.push('give either leadMinutes or steps');
      steps = stepsOf(body.steps, typeof bf === 'number' ? bf : 0, errors);
    }
    if (errors.length) return { ok: false, errors };

    this.stop();
    const dt = CAL.tickSec * 1000;
    const now = this.clock.now();
    const backfillMin = bf as number;
    const leadMin = lead as number;
    const startMs = Math.floor((now - backfillMin * 60_000) / dt) * dt;
    const seed = (body.seed as number | string | undefined) ?? now;
    const runId = typeof body.runId === 'string' ? body.runId : newRunId(now);
    this.currentRunId = runId;

    // Without steps, the history before the lead is the previous release at baseline traffic.
    const withLead = !steps && backfillMin > 0;
    const engine = new Engine({
      seed,
      runId,
      state: withLead ? previousState(state) : state,
      scenario: withLead ? presetScenario('baseline')! : scenario,
      startMs,
      sink: this.sink,
    });
    this.engine = engine;
    const upToNow = () => Math.floor(this.clock.now() / dt) * dt;
    this.writing = { engine, fromMs: startMs, toMs: now };
    try {
      if (steps) {
        for (const step of steps) {
          await engine.advanceTo(Math.floor((now - step.atMinutesAgo * 60_000) / dt) * dt, 20);
          if (step.state) engine.applyState(step.state, engine.lastTickEnd);
          if (step.scenario) engine.applyScenario(step.scenario);
        }
        await engine.advanceTo(upToNow(), 20);
      } else if (backfillMin > 0) {
        await engine.advanceTo(leadMin > 0 ? Math.floor((now - leadMin * 60_000) / dt) * dt : upToNow(), 20);
        // Incident 1's "new deployment goes live" is a real, visible deploy in the data.
        engine.applyState(state, engine.lastTickEnd);
        engine.applyScenario(scenario);
        if (leadMin > 0) await engine.advanceTo(upToNow(), 20);
      }
    } finally {
      this.writing = null;
    }
    this.startLoop(engine);
    return { ok: true, value: { runId, seed, state: engine.state, scenario: engine.scenario, backfillMinutes: backfillMin, leadMinutes: leadMin, startedAt: new Date(startMs).toISOString(), transitions: engine.status().transitions } };
  }

  private startLoop(engine: Engine): void {
    this.timer = setInterval(() => {
      if (this.busy || this.engine !== engine) return;
      this.busy = true;
      engine
        .advanceTo(this.clock.now())
        .catch((e) => console.error('tick failed:', e))
        .finally(() => {
          this.busy = false;
        });
    }, 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
