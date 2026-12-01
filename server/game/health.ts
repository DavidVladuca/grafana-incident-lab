// How the shop is doing right now, read from the metrics the player sees, and the verdict the game gives it when an
// incident is closed. The verdict says only what is visible: it does not say whether the repair was the best one.
// The payment provider's own failures are allowed for: neither its errors nor its slowness count against the shop.
// The limits below come from the Stage K measurements (docs/audit/stage-k.md); test/lab/health.test.ts holds them to
// the verdicts agreed for the built repairs, and `npm run sim:verdicts` checks those against the running stack.
import type { HealthVerdict } from '../../src/game/session.ts';
import type { Metrics } from './metrics.ts';

export const HEALTH_WINDOW_SEC = 60;

export type { HealthVerdict };

/** Shares are between 0 and 1. A reading is null when the metrics hold nothing for it. */
export interface Health {
  /** Checkout requests per second, retries included. */
  checkoutsPerSec: number | null;
  /** Checkouts that ended in a server error of the shop's own: not a declined card, not the provider's error. */
  failedCheckouts: number | null;
  /** Checkouts that failed because the payment provider answered with an error. */
  providerFailures: number | null;
  /** Checkouts turned away by the shop's own rate limit. */
  rejectedCheckouts: number | null;
  /** Server errors of the shop's own, as a share of all requests. */
  serverErrors: number | null;
  /** Checkout and payment call latency, 95th percentile. */
  checkoutSec: number | null;
  providerSec: number | null;
  /** Most requests waiting for a database connection at once. */
  waiting: number | null;
  /** Container restarts, and the fewest pods that were ready. Both explain a verdict; neither decides it. */
  restarts: number | null;
  podsAvailable: number | null;
}

/** A failed share this large is failing, however quick the answers are. */
const FAILING_SHARE = 0.2;
/** A failed share this large is failing when checkout is also slow: the trouble of an incident left as it was. */
const FAILING_SHARE_IF_SLOW = 0.02;
/** From these shares on, the shop is not stable. */
const UNSTABLE_SHARE = 0.05;
const REJECTING_SHARE = 0.05;
/** Checkout is slow when it takes this much longer than the payment call inside it. */
const OWN_DELAY_SEC = 1;

export function healthQueries(runId: string): Record<keyof Health, string> {
  const W = `${HEALTH_WINDOW_SEC}s`;
  const api = `job="wintergear/shop-api",lab_run_id="${runId}"`;
  const checkout = 'http_route="/api/checkout"';
  const ownError = 'http_response_status_code=~"5..",error_type!="payment_error"';
  const requests = (...extra: string[]) => `sum(rate(http_server_request_duration_seconds_count{${[api, ...extra].join(',')}}[${W}]))`;
  // A share of nothing at all stays empty; a share with no matching requests is 0.
  const share = (part: string, ...of: string[]) => `(${requests(...of, part)} or vector(0)) / ${requests(...of)}`;
  const p95 = (metric: string, extra = '') => `histogram_quantile(0.95, sum by (le) (rate(${metric}_bucket{${api}${extra}}[${W}])))`;

  return {
    checkoutsPerSec: requests(checkout),
    failedCheckouts: share(ownError, checkout),
    providerFailures: share('error_type="payment_error"', checkout),
    rejectedCheckouts: share('http_response_status_code="429"', checkout),
    serverErrors: share(ownError),
    checkoutSec: p95('http_server_request_duration_seconds', `,${checkout}`),
    providerSec: p95('http_client_request_duration_seconds'),
    waiting: `max_over_time(sum(db_client_connection_pending_requests{${api}})[${W}:5s])`,
    restarts: `sum(max_over_time(k8s_container_restarts{${api}}[${W}]) - min_over_time(k8s_container_restarts{${api}}[${W}])) or vector(0)`,
    podsAvailable: `min_over_time(max(k8s_deployment_available{${api}})[${W}:5s])`,
  };
}

/** Reads the last minute of a run, now or as it was at a past moment. Rejects when the metrics cannot be asked. */
export async function readHealth(metrics: Metrics, runId: string, atMs?: number): Promise<Health> {
  const queries = Object.entries(healthQueries(runId));
  const values = await Promise.all(queries.map(([, query]) => metrics.query(query, atMs)));
  return Object.fromEntries(queries.map(([name], i) => [name, values[i]])) as unknown as Health;
}

/** The verdict on a reading, or null when it cannot be judged: no checkouts, or no data about them. */
export function verdictOf(health: Health): HealthVerdict | null {
  const { checkoutsPerSec, failedCheckouts, rejectedCheckouts, serverErrors, checkoutSec, providerSec } = health;
  if (!checkoutsPerSec || failedCheckouts === null || rejectedCheckouts === null || serverErrors === null) return null;
  const failed = Math.max(failedCheckouts, serverErrors);
  // Fast answers prove nothing on their own: a shop with no pods ready refuses everything at once.
  const slow = checkoutSec !== null && checkoutSec - (providerSec ?? 0) > OWN_DELAY_SEC;
  if (failed >= FAILING_SHARE || (slow && failed >= FAILING_SHARE_IF_SLOW)) return 'still-failing';
  if (slow || failed >= UNSTABLE_SHARE || rejectedCheckouts >= REJECTING_SHARE) return 'partly-stable';
  return 'stable';
}
