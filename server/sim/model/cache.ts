// Naive Redis cache for availability and catalogue reads: one TTL for every key, so all keys expire together.
// Hit ratio is high between expiries; at each expiry the whole key set misses at once and the database takes
// the refresh (a stampede). A cold cache starts with a miss storm and warms up.

import { CAL } from '../calibration.ts';

export interface CacheState {
  /** When the cache became active (cold start). */
  sinceMs: number;
}

/** Expiry times (ms) of the synchronised key set, after warm-up. */
export function expiryTimes(sinceMs: number, fromMs: number, toMs: number): number[] {
  const c = CAL.cache;
  const first = sinceMs + c.warmupSec * 1000 + c.ttlSec * 1000;
  const out: number[] = [];
  for (let e = first; e <= toMs; e += c.ttlSec * 1000) if (e > fromMs) out.push(e);
  return out;
}

/** Share of cacheable reads served from the cache at time t. */
export function cacheHit(state: CacheState, t: number): number {
  const c = CAL.cache;
  const age = (t - state.sinceMs) / 1000;
  if (age < 0) return 0;
  if (age < c.warmupSec) return c.hitCold + (c.hitSteady - c.hitCold) * (age / c.warmupSec);
  // Seconds since the most recent synchronised expiry.
  const sinceExpiry = (age - c.warmupSec) % c.ttlSec;
  const hasExpired = age - c.warmupSec >= c.ttlSec;
  if (hasExpired && sinceExpiry < c.stampedeSec) {
    return c.hitDuringStampede + (c.hitSteady - c.hitDuringStampede) * (sinceExpiry / c.stampedeSec);
  }
  return c.hitSteady;
}

/** Fraction of the key set currently present (for redis.db.keys). */
export function keyFill(state: CacheState, t: number): number {
  const c = CAL.cache;
  const age = (t - state.sinceMs) / 1000;
  if (age < 0) return 0;
  if (age < c.warmupSec) return Math.min(1, age / c.warmupSec);
  const sinceExpiry = (age - c.warmupSec) % c.ttlSec;
  if (age - c.warmupSec >= c.ttlSec && sinceExpiry < c.stampedeSec) return Math.max(0.02, sinceExpiry / c.stampedeSec);
  return 1;
}
