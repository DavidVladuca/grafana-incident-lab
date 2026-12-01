// How one request of the shop fares, drawn from the telemetry reading: it takes as long as requests do right now, and
// fails or is turned away as often.
import type { RouteHealth, ShopReading, ShopRoute } from '../game/session';

/** What a request costs besides the server: the browser and the network. */
const NETWORK_MS = 80;
/** Without a reading, a request takes about this long. */
const CALM_MS = 150;
/** The slowest 5% take up to this much longer than the 95th percentile. */
const TAIL = 1.25;

/** The server latency of a request that is quicker than `q` (0 to 1) of all requests, in ms. */
export function latencyMs({ p50Sec, p95Sec }: RouteHealth, q: number): number {
  const lerp = (from: number, to: number, at: number) => from + (to - from) * at;
  const p50 = p50Sec * 1000;
  const p95 = Math.max(p95Sec * 1000, p50);
  if (q < 0.5) return lerp(p50 * 0.6, p50, q / 0.5);
  if (q < 0.95) return lerp(p50, p95, (q - 0.5) / 0.45);
  return lerp(p95, p95 * TAIL, (q - 0.95) / 0.05);
}

export type Outcome = 'ok' | 'failed' | 'rejected';

/**
 * One page request that depends on these endpoints: it waits for the slowest, and fails if any of them fails.
 * `random` is replaced in tests.
 */
export function draw(reading: ShopReading | null, routes: ShopRoute[], random: () => number = Math.random): { delayMs: number; outcome: Outcome } {
  let delayMs = 0;
  let outcome: Outcome = 'ok';
  for (const route of routes) {
    const health = reading?.[route];
    if (!health) {
      delayMs = Math.max(delayMs, NETWORK_MS + CALM_MS * random());
      continue;
    }
    delayMs = Math.max(delayMs, NETWORK_MS + latencyMs(health, random()));
    const fate = random();
    if (fate < health.rejected) outcome = outcome === 'failed' ? outcome : 'rejected';
    else if (fate < health.rejected + health.failed) outcome = 'failed';
  }
  return { delayMs, outcome };
}
