// RuntimeState: everything that evolves tick by tick. Only the model changes it; reset at the start of each run.

import type { Release, SystemState } from '../../../src/sim/contract.ts';
import type { MetricRegistry } from '../emit/registry.ts';
import type { ResourceDesc } from '../emit/types.ts';

/** Application configuration a pod picks up during a config rollout (no restart). */
export interface PodConfig {
  poolPerReplica: number;
  admissionRps: number | null;
  sqlTimeoutSec: number;
  paymentFlow: SystemState['paymentFlow'];
  paymentGuard: SystemState['paymentGuard'];
  paymentIdempotency: boolean;
  clientBackoff: boolean;
}

export const CONFIG_FIELDS = ['poolPerReplica', 'admissionRps', 'sqlTimeoutSec', 'paymentFlow', 'paymentGuard', 'paymentIdempotency', 'clientBackoff'] as const satisfies readonly (keyof SystemState)[];

export function configOf(state: SystemState): PodConfig {
  return {
    poolPerReplica: state.poolPerReplica,
    admissionRps: state.admissionRps,
    sqlTimeoutSec: state.sqlTimeoutSec,
    paymentFlow: state.paymentFlow,
    paymentGuard: state.paymentGuard,
    paymentIdempotency: state.paymentIdempotency,
    clientBackoff: state.clientBackoff,
  };
}

/** What a ReplicaSet runs. Changing any of these means a rolling deploy. */
export interface PodSpec {
  rsHash: string;
  release: Release;
  /** The memory defect is active in this code. */
  leaky: boolean;
  memoryMiB: number;
  /** service.version shown to players. */
  version: string;
}

export type PodPhase = 'starting' | 'ready' | 'down' | 'terminating' | 'gone';

export interface Pod {
  name: string;
  spec: PodSpec;
  config: PodConfig;
  resource: ResourceDesc;
  registry: MetricRegistry;
  phase: PodPhase;
  createdMs: number;
  /** Current container incarnation. */
  startedMs: number;
  readyMs: number;
  /** Traffic stops at this time (termination requested). */
  drainMs?: number;
  /** The process ends at this time (kill or OOM). */
  endMs?: number;
  restarts: number;
  /** Consecutive short-lived crashes, for restart back-off. */
  crashStreak: number;
  lastOom?: { atMs: number };
  heap: {
    baseBytes: number;
    leakedBytes: number;
    usedBytes: number;
    limitBytes: number;
    workingSetBytes: number;
  };
  gc: { share: number; lastMajorPauseMs: number };
  /** Counters since container start. */
  served: number;
  /** Standing queues (requests waiting) at the pod's pool and CPU. */
  queues: { pool: number; loop: number };
  /** Payment circuit breaker of this process: 0 closed, 1 half-open, 2 open. */
  breaker: { state: 0 | 1 | 2; openedAtMs: number; calls: number; failures: number };
  /** Token bucket for the checkout rate limit. */
  admission: { tokens: number; lastMs: number };
}

export interface RuntimeState {
  pods: Pod[];
  deployment: {
    name: string;
    desired: number;
    spec: PodSpec;
    /** Replica sets that existed, oldest first. */
    replicaSets: { rsHash: string; version: string; createdMs: number }[];
  };
  /** Run-relative start of the cron schedule, if any. */
  restartSchedule: { everyMin: number; nextMs: number } | null;
  /** Number of config rollouts so far (shown as a revision in events). */
  configRevision: number;
  /** Infrastructure as it is right now (differs from SystemState while a transition plays out). */
  infra: Infra;
  db: { cpuQueue: number; waitMs: number; lockWaitMs: number; cpuRho: number };
  pb: { queue: number; waitMs: number };
  /** Payments that need manual reconciliation (double charges, charges without an order). */
  reconciliationPending: number;
}

export interface Infra {
  indexPresent: boolean;
  postgresMaxConnections: number;
  dbSize: SystemState['dbSize'];
  pgBouncer: boolean;
  cache: SystemState['cache'];
  /** CREATE INDEX CONCURRENTLY in progress. */
  indexBuild: { startMs: number; endMs: number } | null;
  /** Postgres restart or failover: every connection fails in this interval. */
  pgDown: { fromMs: number; toMs: number } | null;
  /** When the cache became active (cold start), if it is. */
  cacheSinceMs: number | null;
  /** When PgBouncer became active, if it is. */
  pgBouncerSinceMs: number | null;
}

export const infraOf = (s: SystemState, startMs: number): Infra => ({
  indexPresent: s.indexPresent,
  postgresMaxConnections: s.postgresMaxConnections,
  dbSize: s.dbSize,
  pgBouncer: s.pgBouncer,
  cache: s.cache,
  indexBuild: null,
  pgDown: null,
  cacheSinceMs: s.cache === 'naive-5min' ? startMs - 3_600_000 : null,
  pgBouncerSinceMs: s.pgBouncer ? startMs - 3_600_000 : null,
});

/** A planned change when a new state is applied, as returned by PUT /state. */
export interface Transition {
  kind: 'rolling-deploy' | 'scale' | 'index-build' | 'postgres-restart' | 'sidecar' | 'config-rollout' | 'restart-schedule' | 'provider-switch';
  fields: string[];
  description: string;
  /** Rough duration in seconds. */
  durationSec: number;
}
