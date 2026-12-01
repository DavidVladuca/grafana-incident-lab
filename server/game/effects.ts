// Has a repair taken effect? One check per system setting it changes, read from the same telemetry the player sees.
// Signals that look healthy only because the trouble has not started again do not count until every change is in
// effect. Rules: docs/plans/step-5-all-paths.md, Stage M.
import { STATE_FIELDS, type SystemState } from '../../src/sim/contract.ts';
import { PROVIDER_ADDRESS } from '../sim/model/resources.ts';
import { displayVersion } from '../sim/releases.ts';
import type { Metrics } from './metrics.ts';

/** Prometheus for the metrics, Loki for the Kubernetes events. */
export interface Sources {
  metrics: Metrics;
  events: Metrics;
}

/** A repair of a run: the system before and after it, and when it was applied. */
export interface Change {
  runId: string;
  prev: SystemState;
  next: SystemState;
  appliedAtMs: number;
}

export interface Check {
  from: keyof Sources;
  query: string;
  holds: (value: number | null) => boolean;
}

export type Setting = keyof SystemState;

export const changedSettings = (prev: SystemState, next: SystemState): Setting[] => STATE_FIELDS.filter((f) => prev[f] !== next[f]);

/** Settings that reach the pods as configuration, without a restart. Each pod reports applying it. */
export const CONFIG_SETTINGS: readonly Setting[] = ['admissionRps', 'clientBackoff', 'sqlTimeoutSec', 'paymentFlow', 'paymentGuard', 'paymentIdempotency'];

/** A pod reports its metrics every few seconds, so a longer look back would still see replaced pods. */
const LIVE = '15s';
const RECENT = '30s';
/** The generator may stamp a change a moment before the game records it. */
const CLOCK_SLACK_SEC = 10;
const MIB = 1024 * 1024;

/** The checks that must all hold, at the moment `atMs`, for the repair to be in effect then. */
export function effectChecks({ runId, prev, next, appliedAtMs }: Change, atMs: number): Check[] {
  const run = `lab_run_id="${runId}"`;
  const api = `job="wintergear/shop-api",${run}`;
  const metric = (query: string, holds: Check['holds']): Check => ({ from: 'metrics', query, holds });
  const isOne = (v: number | null) => v === 1;
  const positive = (v: number | null) => v !== null && v > 0;
  /** Every live series of a gauge has the value. */
  const allAre = (series: string, value: number) => metric(`min(last_over_time(${series}[${LIVE}]) == bool ${value})`, isOne);
  const event = (reason: string, atLeast: number): Check => {
    const sec = Math.floor((atMs - appliedAtMs) / 1000) + CLOCK_SLACK_SEC;
    return {
      from: 'events',
      query: `sum(count_over_time({service_name="k8s-events"} | ${run} | k8s_event_reason="${reason}" [${Math.max(1, sec)}s]))`,
      holds: (v) => v !== null && v >= atLeast,
    };
  };

  const checkFor: Record<Setting, () => Check | null> = {
    // Replaced pods linger in the metrics for a few minutes, so this asks who serves requests now.
    release: () => {
      const requests = (extra = '') => `sum(rate(http_server_request_duration_seconds_count{${api}${extra}}[${RECENT}]))`;
      return metric(`${requests(`,service_version="${displayVersion(next.release)}"`)} / ${requests()}`, (v) => v !== null && v > 0.999);
    },
    // Only ever changes together with the release.
    memoryLeak: () => null,
    replicas: () =>
      metric(
        `(min(last_over_time(k8s_deployment_desired{${api}}[${LIVE}])) == bool ${next.replicas}) * (min(last_over_time(k8s_deployment_available{${api}}[${LIVE}])) == bool ${next.replicas})`,
        isOne,
      ),
    memoryMiB: () => allAre(`k8s_container_memory_limit_bytes{${api}}`, next.memoryMiB * MIB),
    indexPresent: () =>
      next.indexPresent ? metric(`max(last_over_time(postgresql_index_build_progress_ratio{${run}}[${LIVE}]))`, (v) => v !== null && v >= 1) : null,
    poolPerReplica: () => allAre(`db_client_connection_max{${api}}`, next.poolPerReplica),
    postgresMaxConnections: () => allAre(`postgresql_connection_max{${run}}`, next.postgresMaxConnections),
    // The bigger tier comes with the new connection limit, after a switchover.
    dbSize: () => allAre(`postgresql_connection_max{${run}}`, next.postgresMaxConnections),
    pgBouncer: () => (next.pgBouncer ? metric(`sum(last_over_time(pgbouncer_clients{${run}}[${LIVE}]))`, positive) : null),
    cache: () => (next.cache === 'none' ? null : metric(`sum(rate(redis_keyspace_hits_total{${run}}[${RECENT}]))`, positive)),
    paymentProvider: () => {
      const calls = (extra = '') => `sum(rate(http_client_request_duration_seconds_count{${api}${extra}}[${RECENT}]))`;
      return metric(`${calls(`,server_address="${PROVIDER_ADDRESS[next.paymentProvider]}"`)} / ${calls()}`, (v) => v !== null && v > 0.999);
    },
    admissionRps: () => event('ConfigApplied', prev.replicas),
    clientBackoff: () => event('ConfigApplied', prev.replicas),
    sqlTimeoutSec: () => event('ConfigApplied', prev.replicas),
    paymentFlow: () => event('ConfigApplied', prev.replicas),
    paymentGuard: () => event('ConfigApplied', prev.replicas),
    paymentIdempotency: () => event('ConfigApplied', prev.replicas),
    restartEveryMin: () => event(next.restartEveryMin === null ? 'CronJobDeleted' : 'CronJobScheduled', 1),
  };

  const checks = changedSettings(prev, next).flatMap((setting) => checkFor[setting]() ?? []);
  // Several settings can share a check.
  return [...new Map(checks.map((c) => [c.query, c])).values()];
}

/** Whether the repair was in effect at the moment. Rejects when the telemetry cannot be read. */
export async function inEffect(sources: Sources, change: Change, atMs: number): Promise<boolean> {
  if (atMs <= change.appliedAtMs) return false;
  const results = await Promise.all(effectChecks(change, atMs).map(async (c) => c.holds(await sources[c.from].query(c.query, atMs))));
  return results.every(Boolean);
}
