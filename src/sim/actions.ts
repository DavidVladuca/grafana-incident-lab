// Actions the player can take, and the pure rule set that turns (state, action) into the next state.
// Environment-neutral: no DOM, no Node imports. Rules come from designMeta.rules in grafana_incident_tree_v2.json.

import type { SystemState } from './contract.ts';

export const ACTION_IDS = [
  'patch-leak',
  'rollback',
  'scale-replicas-4',
  'raise-memory-2gib',
  'create-index',
  'add-cache',
  'raise-pool-45',
  'cap-pool-24',
  'cap-pool-12',
  'rate-limit-50',
  'batched-hotfix',
  'db-tier-up',
  'sql-timeout-15',
  'sql-timeout-2',
  'pgbouncer',
  'max-connections-150',
  'rolling-restart-5',
  'restructure-checkout',
  'payment-guard',
  'failover-secondary',
  'client-backoff',
  'payment-idempotency',
] as const;
export type ActionId = (typeof ACTION_IDS)[number];

/** The default manifest every release rollout re-applies. */
export const DEFAULT_MANIFEST = { replicas: 2, memoryMiB: 512 } as const;

/** A release rollout: new code, default manifest. App config, DB/infra settings and cron schedules persist. */
const rollout = (s: SystemState, change: Partial<SystemState>): SystemState => ({ ...s, ...change, ...DEFAULT_MANIFEST });

interface ActionDef {
  /** Player-facing title. */
  title: string;
  apply: (s: SystemState) => SystemState;
}

export const ACTIONS: Record<ActionId, ActionDef> = {
  'patch-leak': {
    title: 'Deploy the leak patch',
    apply: (s) => rollout(s, s.release === 'new-leaky' ? { release: 'new-safe', memoryLeak: false } : { memoryLeak: false }),
  },
  rollback: {
    title: 'Roll back to the previous stable release',
    apply: (s) => rollout(s, { release: 'legacy', memoryLeak: false }),
  },
  'scale-replicas-4': { title: 'Scale the API to 4 replicas', apply: (s) => ({ ...s, replicas: 4 }) },
  'raise-memory-2gib': { title: 'Raise pod memory limit 512 MiB → 2 GiB', apply: (s) => ({ ...s, memoryMiB: 2048 }) },
  'create-index': { title: 'Create the missing composite index concurrently', apply: (s) => ({ ...s, indexPresent: true }) },
  'add-cache': { title: 'Add a 5-minute availability cache', apply: (s) => ({ ...s, cache: 'naive-5min' }) },
  'raise-pool-45': { title: 'Raise per-replica DB pool 20 → 45', apply: (s) => ({ ...s, poolPerReplica: 45 }) },
  'cap-pool-24': { title: 'Cap DB pool per replica 45 → 24', apply: (s) => ({ ...s, poolPerReplica: 24 }) },
  'cap-pool-12': { title: 'Cap DB pool per replica 20 → 12', apply: (s) => ({ ...s, poolPerReplica: 12 }) },
  'rate-limit-50': { title: 'Rate-limit checkout to 50 req/s', apply: (s) => ({ ...s, admissionRps: 50 }) },
  'batched-hotfix': {
    title: 'Deploy the batched-availability hotfix',
    apply: (s) => rollout(s, s.release === 'legacy' ? { release: 'legacy-patched' } : {}),
  },
  'db-tier-up': { title: 'Scale PostgreSQL up one tier', apply: (s) => ({ ...s, dbSize: 'large', postgresMaxConnections: 150 }) },
  'sql-timeout-15': { title: 'Increase SQL statement timeout 2 s → 15 s', apply: (s) => ({ ...s, sqlTimeoutSec: 15 }) },
  'sql-timeout-2': { title: 'Restore SQL statement timeout 15 s → 2 s', apply: (s) => ({ ...s, sqlTimeoutSec: 2 }) },
  pgbouncer: { title: 'Add PgBouncer in front of PostgreSQL', apply: (s) => ({ ...s, pgBouncer: true }) },
  'max-connections-150': { title: 'Raise PostgreSQL max_connections 60 → 150', apply: (s) => ({ ...s, postgresMaxConnections: 150 }) },
  'rolling-restart-5': { title: 'Schedule rolling restart every 5 minutes', apply: (s) => ({ ...s, restartEveryMin: 5 }) },
  'restructure-checkout': {
    title: 'Deploy checkout with payment authorization outside the DB transaction',
    // The restructured checkout reserves, commits, then pays: it also carries an idempotency key (design states).
    apply: (s) => rollout(s, { paymentFlow: 'short-transaction', paymentIdempotency: true }),
  },
  'payment-guard': { title: 'Add a 2 s payment timeout + circuit breaker', apply: (s) => ({ ...s, paymentGuard: 'timeout+breaker' }) },
  'failover-secondary': { title: 'Fail over to the secondary payment provider', apply: (s) => ({ ...s, paymentProvider: 'secondary' }) },
  'client-backoff': { title: 'Enable client exponential backoff with jitter', apply: (s) => ({ ...s, clientBackoff: true }) },
  'payment-idempotency': {
    title: 'Add payment idempotency keys and stop retrying on ambiguous timeouts',
    apply: (s) => ({ ...s, paymentIdempotency: true }),
  },
};

/** Pure: the state after the player takes an action. Never mutates its input. */
export function applyAction(state: SystemState, actionId: ActionId): SystemState {
  const def = ACTIONS[actionId];
  if (!def) throw new Error(`unknown action "${String(actionId)}"`);
  return def.apply({ ...state });
}

/**
 * Every choice title used in grafana_incident_tree_v2.json → ActionId.
 * Several titles are different wordings of one action (the "merged" ones are listed in docs/plans/step-3-game-engine.md).
 */
export const TITLE_TO_ACTION: Readonly<Record<string, ActionId>> = {
  'Patch retained-request memory leak (safe hotfix)': 'patch-leak',
  'Deploy the leak patch': 'patch-leak',
  'Roll back to previous stable release': 'rollback',
  'Scale API from 2 to 4 replicas': 'scale-replicas-4',
  'Add 2 more API replicas (2 → 4)': 'scale-replicas-4',
  'Scale to four 2-GiB API replicas': 'scale-replicas-4',
  'Raise pod memory limit 512 MiB → 2 GiB': 'raise-memory-2gib',
  'Create the missing composite index concurrently': 'create-index',
  'Add 5-minute Redis availability cache': 'add-cache',
  'Cache availability for 5 minutes': 'add-cache',
  'Raise per-replica DB pool 20 → 45': 'raise-pool-45',
  'Cap DB pool per replica 45 → 24': 'cap-pool-24',
  'Cap DB pool per replica 20 → 12': 'cap-pool-12',
  'Rate-limit checkout to 50 req/s': 'rate-limit-50',
  'Deploy batched-availability hotfix to the legacy release': 'batched-hotfix',
  'Deploy the batched-availability hotfix to the legacy release': 'batched-hotfix',
  'Scale PostgreSQL up one tier': 'db-tier-up',
  'Increase SQL statement timeout 2 s → 15 s': 'sql-timeout-15',
  'Restore SQL statement timeout 15 s → 2 s': 'sql-timeout-2',
  'Add PgBouncer in front of PostgreSQL': 'pgbouncer',
  'Raise PostgreSQL max_connections 60 → 150': 'max-connections-150',
  'Schedule rolling restart every 5 minutes': 'rolling-restart-5',
  'Deploy checkout with payment authorization outside the DB transaction': 'restructure-checkout',
  'Add a 2 s payment timeout + circuit breaker': 'payment-guard',
  'Fail over to the secondary payment provider': 'failover-secondary',
  'Enable client exponential backoff with jitter': 'client-backoff',
  'Add payment idempotency keys and stop retrying on ambiguous timeouts': 'payment-idempotency',
};

export function actionForTitle(title: string): ActionId {
  const id = TITLE_TO_ACTION[title];
  if (!id) throw new Error(`no ActionId for choice title "${title}"`);
  return id;
}

/**
 * The design's merge rule: states are equal when their normalized effective state is identical. Fields that cannot
 * change behaviour are ignored: the reservations index under a legacy release, which never queries that table.
 */
export function normalizeState(s: SystemState): SystemState {
  const legacy = s.release === 'legacy' || s.release === 'legacy-patched';
  return legacy ? { ...s, indexPresent: false } : { ...s };
}

/** Field-by-field differences between two states after normalization, as "field: expected → got" strings. */
export function diffStates(expected: SystemState, actual: SystemState): string[] {
  const a = normalizeState(expected) as unknown as Record<string, unknown>;
  const b = normalizeState(actual) as unknown as Record<string, unknown>;
  return Object.keys(a)
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => `${k}: expected ${JSON.stringify(a[k])}, got ${JSON.stringify(b[k])}`);
}
