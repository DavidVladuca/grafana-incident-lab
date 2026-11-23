// Queueing building block used for every resource: pod CPU, per-pod DB pools, Postgres CPU.
//
// A station has `servers` parallel servers, a mean service time and an arrival rate. Below saturation the
// wait follows the Sakasegawa approximation of M/M/c (it grows sharply as utilisation approaches 1).
// Above saturation a queue builds from tick to tick; waiting longer than `maxWaitMs` makes a request give up,
// which bounds the queue and turns the excess load into failures. Little's law ties it together:
// busy servers = arrival rate x time each request holds one.

/** Mean wait (ms) of an M/M/c queue by the Sakasegawa approximation. */
export function sakasegawa(rho: number, servers: number, serviceMs: number): number {
  if (rho <= 0 || servers <= 0) return 0;
  const r = Math.min(rho, 0.995);
  return (Math.pow(r, Math.sqrt(2 * (servers + 1)) - 1) / (servers * (1 - r))) * serviceMs;
}

export interface StationResult {
  /** Offered load / capacity (can exceed 1). */
  rho: number;
  /** Capacity in requests per second. */
  mu: number;
  /** Mean wait from the standing queue, ms. */
  detWaitMs: number;
  /** Mean wait from random clustering of arrivals below saturation, ms. */
  stochWaitMs: number;
  /** Share of arrivals that give up (timeout) while waiting. */
  abandonFrac: number;
  /** Queue length at the end of the tick. */
  nextQueue: number;
  /** Servers busy on average (Little's law, capped at the server count). */
  busy: number;
}

/**
 * One tick of a station.
 * @param queue requests waiting at the start of the tick
 * @param lambda arrival rate, requests per second
 * @param serviceMs mean service (hold) time, ms
 */
export function stationStep(queue: number, lambda: number, serviceMs: number, servers: number, maxWaitMs: number, dtSec: number): StationResult {
  const sec = Math.max(serviceMs, 1e-6) / 1000;
  const mu = servers / sec;
  const rho = lambda / mu;
  let next = queue + (lambda - mu) * dtSec;
  const cap = (mu * maxWaitMs) / 1000;
  let abandonRate = 0;
  if (next > cap) {
    abandonRate = (next - cap) / dtSec;
    next = cap;
  }
  if (next < 0) next = 0;
  const detWaitMs = ((queue + next) / 2 / mu) * 1000;
  const stochWaitMs = rho < 1 && next < 1 ? sakasegawa(rho, servers, serviceMs) : 0;
  let abandonFrac = lambda > 0 ? abandonRate / lambda : 0;
  if (stochWaitMs > 0) abandonFrac += Math.exp(-maxWaitMs / stochWaitMs) * Math.min(1, rho);
  return { rho, mu, detWaitMs, stochWaitMs, abandonFrac: Math.min(1, abandonFrac), nextQueue: next, busy: Math.min(servers, lambda * sec) };
}
