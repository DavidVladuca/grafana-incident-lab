// What one shop call experiences, drawn from what customers really experience on its route (the customer view, which
// comes from the request metrics of the current run). Pure: the caller supplies the random numbers.

import type { RouteExperience } from '../sim/api-types';

/** The UI stays usable: no call takes longer than this, whatever the metrics say. */
export const MAX_LATENCY_MS = 8000;

export type Outcome = 'ok' | 'error' | 'throttled';

export interface Sample {
  /** Time the call takes, in ms (network and rendering time included). */
  latencyMs: number;
  outcome: Outcome;
}

/** Time of the network and the browser, on top of what the server takes. */
export function baseLatency(rand: () => number): number {
  return 80 + rand() * 80;
}

/** Server time drawn between the route's p50 and p95 (a long tail beyond p95). */
export function serverTime(e: RouteExperience, rand: () => number): number {
  const p50 = Math.max(0, e.p50Ms);
  const p95 = Math.max(p50, e.p95Ms);
  const u = rand();
  if (u < 0.5) return p50 * (0.5 + u);
  if (u < 0.95) return p50 + (p95 - p50) * ((u - 0.5) / 0.45);
  return p95 * (1 + ((u - 0.95) / 0.05) * 0.6);
}

/** One call to a route. With no experience (no game, or the controller is down) the shop is healthy. */
export function sampleCall(experience: RouteExperience | null, rand: () => number = Math.random): Sample {
  if (!experience || experience.requestsPerSec <= 0) return { latencyMs: baseLatency(rand), outcome: 'ok' };
  const latencyMs = Math.min(MAX_LATENCY_MS, baseLatency(rand) + serverTime(experience, rand));
  const r = rand();
  if (r < experience.serverErrorRatio) return { latencyMs, outcome: 'error' };
  if (r < experience.serverErrorRatio + experience.throttledRatio) return { latencyMs, outcome: 'throttled' };
  return { latencyMs, outcome: 'ok' };
}

/** The extra check a payment goes through: it fails (after the wait) with the share of failed payment attempts. */
export function paymentFails(paymentFailureRatio: number, rand: () => number = Math.random): boolean {
  return rand() < paymentFailureRatio;
}
