// Every tunable number of the game controller lives here (and nowhere else). Timing is in milliseconds at real speed.
// One env override scales the waits the player sits through: CONTROLLER_TIME_SCALE (e.g. 0.05 for a quick test game).
// It does not shorten the simulator's own transitions (deploys, index builds): those are waited out via `settled`.

import { fileURLToPath } from 'node:url';

export interface Timing {
  /** How often to ask the simulator whether the last state change has finished playing out. */
  settlePollMs: number;
  /** Give up waiting for the simulator to settle after this long and carry on. Not scaled. */
  settleTimeoutMs: number;
  /** After settling, keep the current scenario running so the player sees the recovery before the next incident. */
  holdAfterSettleMs: number;
  /** The verification run: the payment slowdown at sustained 5x traffic, short window. */
  verificationMs: number;
  /** The recurrence run: both providers degrade, traffic stays at peak (a multi-hour soak in the fiction). */
  recurrenceMs: number;
}

export const BASE_TIMING: Timing = {
  settlePollMs: 2_000,
  settleTimeoutMs: 5 * 60_000,
  holdAfterSettleMs: 45_000,
  verificationMs: 2 * 60_000,
  recurrenceMs: 3 * 60_000,
};

/** Minutes of healthy history the simulator backfills when a game starts. */
export const BACKFILL_MINUTES = 20;

export interface ControllerConfig {
  port: number;
  bind: string;
  simUrl: string;
  prometheusUrl: string;
  treePath: string;
  timeScale: number;
  timing: Timing;
}

export function scaleTiming(base: Timing, scale: number): Timing {
  return {
    ...base,
    holdAfterSettleMs: Math.round(base.holdAfterSettleMs * scale),
    verificationMs: Math.round(base.verificationMs * scale),
    recurrenceMs: Math.round(base.recurrenceMs * scale),
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ControllerConfig {
  const timeScale = env.CONTROLLER_TIME_SCALE ? Number(env.CONTROLLER_TIME_SCALE) : 1;
  if (!(timeScale > 0 && timeScale <= 10)) throw new Error('CONTROLLER_TIME_SCALE must be a number in (0, 10]');
  return {
    port: Number(env.CONTROLLER_PORT ?? 4500),
    bind: env.CONTROLLER_BIND ?? '127.0.0.1',
    simUrl: (env.SIM_URL ?? 'http://127.0.0.1:4400').replace(/\/+$/, ''),
    prometheusUrl: (env.PROMETHEUS_URL ?? 'http://127.0.0.1:9090').replace(/\/+$/, ''),
    treePath: env.TREE_PATH ?? fileURLToPath(new URL('../../grafana_incident_tree_v2.json', import.meta.url)),
    timeScale,
    timing: scaleTiming(BASE_TIMING, timeScale),
  };
}
