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

  /**
   * Start a new run. Body: { seed?, state?, scenario?, backfillMinutes?, leadMinutes?, runId? }.
   * `leadMinutes` is the part of the backfill that already runs the starting state, so a fault that builds up
   * slowly is visible from the first moment.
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
    if (typeof body.scenario === 'string') {
      const s = presetScenario(body.scenario);
      if (s) scenario = s;
      else errors.push(`scenario: unknown preset "${body.scenario}"`);
    } else if (body.scenario !== undefined) {
      const v = validateScenario(body.scenario);
      if (v.ok) scenario = v.value;
      else errors.push(...v.errors.map((e) => `scenario: ${e}`));
    }
    const bf = body.backfillMinutes ?? this.defaults.backfillMinutes ?? 20;
    if (typeof bf !== 'number' || !(bf >= 0 && bf <= MAX_BACKFILL_MIN)) errors.push(`backfillMinutes must be a number between 0 and ${MAX_BACKFILL_MIN}`);
    const lead = body.leadMinutes ?? 0;
    if (typeof lead !== 'number' || !(lead >= 0 && lead <= (typeof bf === 'number' ? bf : 0))) errors.push('leadMinutes must be a number between 0 and backfillMinutes');
    if (body.seed !== undefined && typeof body.seed !== 'number' && typeof body.seed !== 'string') errors.push('seed must be a number or a string');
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

    const engine = new Engine({
      seed,
      runId,
      state: backfillMin > 0 ? previousState(state) : state,
      scenario: backfillMin > 0 ? presetScenario('baseline')! : scenario,
      startMs,
      sink: this.sink,
    });
    this.engine = engine;
    if (backfillMin > 0) {
      const upToNow = () => Math.floor(this.clock.now() / dt) * dt;
      await engine.advanceTo(leadMin > 0 ? Math.floor((now - leadMin * 60_000) / dt) * dt : upToNow(), 20);
      // Incident 1's "new deployment goes live" is a real, visible deploy in the data.
      engine.applyState(state, engine.lastTickEnd);
      engine.applyScenario(scenario);
      if (leadMin > 0) await engine.advanceTo(upToNow(), 20);
    }
    this.startLoop(engine);
    return { ok: true, value: { runId, seed, state, scenario, backfillMinutes: backfillMin, leadMinutes: leadMin, startedAt: new Date(startMs).toISOString(), transitions: engine.status().transitions } };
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
