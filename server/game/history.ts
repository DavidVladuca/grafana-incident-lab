// The histories the game asks the generator for. Every incident opens on a new run whose past already holds the
// start of the trouble, and a time skip replaces the open incident's run by one whose past holds the incident, the
// repair and what came of it. Each run ends "now" and goes on live. Rules: docs/plans/step-5-all-paths.md, Stage S.
import type { SystemState } from '../../src/sim/contract.ts';
import { previousState } from '../sim/runner.ts';
import type { Stage } from './path.ts';
import type { NewRun } from './simulator.ts';

/** The game's seed; later runs of a game derive theirs from it, so a game stays reproducible. */
export const GAME_SEED = 42;
/** An incident opens this many minutes old, within this much history. */
export const OPEN_LEAD_MIN = 6;
export const OPEN_HISTORY_MIN = 20;
/** A skip looks this far past the repair, after this much of the incident, within this much history. */
export const SKIP_AFTER_MIN = 15;
export const SKIP_INCIDENT_MIN = 6;
/** In a skipped history, the shop shows it works again about this long after the repair. */
export const SKIP_RECOVERY_MIN = 3;
export const SKIP_HISTORY_MIN = 25;

/** The seed of a game's nth run. The first keeps the plain seed that the evidence tests use. */
export const seedOf = (runIndex: number, gameSeed: number | string = GAME_SEED): number | string => (runIndex === 0 ? gameSeed : `${gameSeed}-${runIndex}`);

/**
 * The system before an incident, and what starts it. The first incident is a new release going out, so the history
 * before it runs the previous one; later incidents start with a change in traffic or in the payment provider, on the
 * system as the player left it.
 */
function opening(step: Stage, first: boolean, state: SystemState) {
  return {
    before: { state: first ? previousState(state) : state, scenario: step.before },
    starts: { ...(first ? { state } : {}), scenario: step.scenario },
  };
}

/** A run with the incident already `OPEN_LEAD_MIN` minutes under way. */
export function openingRun(step: Stage, first: boolean, state: SystemState, seed: number | string): NewRun {
  const { before, starts } = opening(step, first, state);
  return { seed, backfillMinutes: OPEN_HISTORY_MIN, ...before, steps: [{ atMinutesAgo: OPEN_LEAD_MIN, ...starts }] };
}

/** A run whose past holds the incident, the repair `SKIP_AFTER_MIN` minutes ago, and what came of it. */
export function skipRun(step: Stage, first: boolean, state: SystemState, repaired: SystemState, seed: number | string): NewRun {
  const { before, starts } = opening(step, first, state);
  return {
    seed,
    backfillMinutes: SKIP_HISTORY_MIN,
    ...before,
    steps: [
      { atMinutesAgo: SKIP_AFTER_MIN + SKIP_INCIDENT_MIN, ...starts },
      { atMinutesAgo: SKIP_AFTER_MIN, state: repaired },
    ],
  };
}
