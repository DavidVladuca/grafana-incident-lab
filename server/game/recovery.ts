// When has an incident recovered? Judged from the same metrics the player sees. Every condition looks at the last
// 30 seconds, so it must have held that long, and each incident includes one that shows the repair itself is in effect:
// signals that look healthy only because the trouble has not started yet do not count.
import type { SystemState } from '../../src/sim/contract.ts';
import { displayVersion } from '../sim/releases.ts';
import type { Metrics } from './metrics.ts';

export const WINDOW_SEC = 30;

export interface Condition {
  query: string;
  holds: (value: number) => boolean;
  /** What the player reads while it does not hold, and once it does. */
  unsettled: string;
  proof: string;
}

export interface Assessment {
  recovered: boolean;
  unsettled: string[];
}

const W = `${WINDOW_SEC}s`;

function conditionsOf(incidentId: string, runId: string, repaired: SystemState): Condition[] {
  const run = `lab_run_id="${runId}"`;
  const api = `job="wintergear/shop-api",${run}`;
  const requests = (extra = '') => `sum(rate(http_server_request_duration_seconds_count{${api}${extra}}[${W}]))`;

  switch (incidentId) {
    case 'incident-01': {
      // Replaced pods linger in the metrics for a few minutes, so this asks who serves requests now.
      const version = `service_version="${displayVersion(repaired.release)}"`;
      return [
        {
          query: `${requests(`,${version}`)} / ${requests()}`,
          holds: (share) => share > 0.999,
          unsettled: 'Some requests are still served by the version being replaced.',
          proof: 'Only the new version serves requests.',
        },
        {
          query: `sum(max_over_time(k8s_container_restarts{${api},${version}}[${W}])) or vector(0)`,
          holds: (restarts) => restarts === 0,
          unsettled: 'Pods of the new version have been restarting.',
          proof: 'No pod of the new version has been restarted.',
        },
      ];
    }
    case 'incident-02':
      return [
        {
          query: `max_over_time(sum(db_client_connection_pending_requests{${api}})[${W}:5s])`,
          holds: (waiting) => waiting <= 2,
          unsettled: 'Requests are still waiting for a database connection.',
          proof: 'No request waits for a database connection.',
        },
        {
          query: `histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{${api},http_route="/api/checkout"}[${W}])))`,
          holds: (seconds) => seconds < 0.4,
          unsettled: 'Checkout is still slower than normal.',
          proof: 'Checkout is as quick as before the trouble.',
        },
        {
          query: `sum(rate(postgresql_sequential_scans_total{${run},db_collection_name="reservations"}[${W}])) or vector(0)`,
          holds: (scans) => scans < 1,
          unsettled: 'The database still reads the whole reservations table.',
          proof: 'The database no longer reads the whole reservations table.',
        },
      ];
    case 'incident-03':
      return [
        {
          query: `(${requests(',http_response_status_code=~"5.."')} or vector(0)) / ${requests()}`,
          holds: (share) => share < 0.01,
          unsettled: 'Too many requests are still failing.',
          proof: 'Server errors are back under 1%.',
        },
        {
          query: `max_over_time(sum(postgresql_activity_count{${run},postgresql_state="idle_in_transaction"})[${W}:5s])`,
          holds: (sessions) => sessions <= 2,
          unsettled: 'Database sessions are still left waiting inside a transaction.',
          proof: 'No database session waits inside a transaction.',
        },
      ];
    default:
      throw new Error(`No recovery conditions for ${incidentId}`);
  }
}

export function recoveryOf(incidentId: string, runId: string, repaired: SystemState) {
  const conditions = conditionsOf(incidentId, runId, repaired);
  return {
    proof: conditions.map((c) => c.proof),
    /** Rejects when the metrics cannot be read. A condition without data does not hold. */
    async assess(metrics: Metrics): Promise<Assessment> {
      const values = await Promise.all(conditions.map((c) => metrics.query(c.query)));
      const unsettled = conditions.filter((c, i) => values[i] === null || !c.holds(values[i]!)).map((c) => c.unsettled);
      return { recovered: unsettled.length === 0, unsettled };
    },
  };
}
