// Scoring: the residual issues of a final SystemState, scored separately for the verification run (V) and the
// recurrence run (R), and the health tier. Pure; reads only SystemState (never node IDs or telemetry).
//
// designMeta.scoringEngine gives the tiers and invariants but not the per-issue severities. The rule table below was
// derived from the V and R lines of the 64 leaves (see docs/plans/step-3-game-engine.md, "Scoring rules") and is
// checked against all of them by the path test. Severities: 0 none, 1 minor, 2 major, 3 critical.

import type { SystemState } from './contract.ts';
import type { HealthTier } from './tree.ts';

export type Severity = 0 | 1 | 2 | 3;
export const SEVERITY_NAMES = ['none', 'minor', 'major', 'critical'] as const;

export type IssueId =
  | 'payment-in-transaction'
  | 'no-idempotency'
  | 'no-payment-guard'
  | 'retry-storm'
  | 'memory-leak'
  | 'missing-index'
  | 'legacy-n-plus-one'
  | 'legacy-release'
  | 'cache-stampede'
  | 'rate-limit-sheds'
  | 'connection-ceiling'
  | 'permissive-sql-timeout'
  | 'scheduled-restarts';

export interface Issue {
  id: IssueId;
  label: string;
  severity: Severity;
}

interface Rule {
  id: IssueId;
  label: string;
  /** Severities for the verification run (V) and the recurrence run (R); both 0 means the issue is absent. */
  rate: (s: SystemState) => { V: Severity; R: Severity };
}

const masked = (s: SystemState): boolean => s.cache !== 'none' || s.admissionRps !== null;
const insideTx = (s: SystemState): boolean => s.paymentFlow === 'inside-transaction';
const guarded = (s: SystemState): boolean => s.paymentGuard === 'timeout+breaker';
const legacy = (s: SystemState): boolean => s.release === 'legacy' || s.release === 'legacy-patched';

export const RULES: readonly Rule[] = [
  {
    id: 'payment-in-transaction',
    label: 'Payment call is made inside the database transaction',
    rate: (s) => {
      if (!insideTx(s)) return { V: 0, R: 0 };
      const secondary = s.paymentProvider === 'secondary';
      // Guarded: the hold is bounded to 2 s but hot-SKU throughput is still capped. Failover alone: fine until the
      // second provider degrades (R), when the convoy repeats.
      if (guarded(s)) return secondary ? { V: 1, R: 2 } : { V: 2, R: 2 };
      return secondary ? { V: 1, R: 3 } : { V: 3, R: 3 };
    },
  },
  { id: 'no-idempotency', label: 'No idempotency key: duplicate authorizations possible on retry', rate: (s) => (s.paymentIdempotency ? { V: 0, R: 0 } : { V: 1, R: 2 }) },
  { id: 'no-payment-guard', label: 'No payment timeout or circuit breaker', rate: (s) => (guarded(s) ? { V: 0, R: 0 } : { V: 0, R: 1 }) },
  {
    id: 'retry-storm',
    label: 'Clients retry without backoff or jitter (retry storm risk)',
    // A circuit breaker or a rate limit turns slow failures into fast ones, which eager clients retry at once.
    rate: (s) => (s.clientBackoff ? { V: 0, R: 0 } : { V: 0, R: guarded(s) || s.admissionRps !== null ? 2 : 1 }),
  },
  {
    id: 'memory-leak',
    label: 'Memory leak still active (heap grows with request count; fails the soak replay)',
    // A 2 GiB heap postpones the first OOM beyond the short verification run.
    rate: (s) => (s.memoryLeak ? { V: s.memoryMiB >= 2048 ? 1 : 2, R: 3 } : { V: 0, R: 0 }),
  },
  {
    id: 'missing-index',
    label: 'Availability query on reservations(sku, status) lacks an index',
    rate: (s) => (legacy(s) || s.indexPresent ? { V: 0, R: 0 } : { V: masked(s) ? 1 : 2, R: 2 }),
  },
  {
    id: 'legacy-n-plus-one',
    label: 'Legacy N+1 availability queries remain',
    rate: (s) => (s.release !== 'legacy' ? { V: 0, R: 0 } : { V: masked(s) ? 1 : 2, R: 2 }),
  },
  { id: 'legacy-release', label: 'Still on the rolled-back legacy release (feature regression)', rate: (s) => (legacy(s) ? { V: 0, R: 1 } : { V: 0, R: 0 }) },
  { id: 'cache-stampede', label: 'Naive synchronized 5-minute cache: stampede risk and stale stock', rate: (s) => (s.cache === 'none' ? { V: 0, R: 0 } : { V: 1, R: 2 }) },
  { id: 'rate-limit-sheds', label: '50 req/s rate limit sheds legitimate checkouts at peak', rate: (s) => (s.admissionRps === null ? { V: 0, R: 0 } : { V: 1, R: 2 }) },
  {
    id: 'connection-ceiling',
    label: 'DB connection demand exceeds max_connections',
    // PgBouncer multiplexes client connections. With the payment call inside the transaction, connections are held
    // for seconds, so the ceiling is actually hit during the verification run.
    rate: (s) => (s.pgBouncer || s.replicas * s.poolPerReplica <= s.postgresMaxConnections ? { V: 0, R: 0 } : { V: insideTx(s) ? 2 : 1, R: 2 }),
  },
  { id: 'permissive-sql-timeout', label: 'SQL timeout of 15 s lets lock waiters pile up', rate: (s) => (s.sqlTimeoutSec > 5 ? { V: 1, R: 2 } : { V: 0, R: 0 }) },
  { id: 'scheduled-restarts', label: '5-minute rolling restarts cut capacity and abort in-flight payments', rate: (s) => (s.restartEveryMin === null ? { V: 0, R: 0 } : { V: 2, R: 2 }) },
];

export interface Score {
  /** Residual issues of the verification run, worst first. */
  V: Issue[];
  /** Residual issues of the recurrence run, worst first. */
  R: Issue[];
  /** Issues whose worst severity over V and R is minor. */
  minorCount: number;
  tier: HealthTier;
}

const worstFirst = (a: Issue, b: Issue): number => b.severity - a.severity;

/** Tier from the scoring engine: Outage / Degraded / Stable with debt / Resilient. */
export function tierOf(V: Issue[], R: Issue[], minorCount: number): HealthTier {
  const max = (xs: Issue[]): number => xs.reduce((m, i) => Math.max(m, i.severity), 0);
  if (max(V) === 3) return 'Outage';
  if (max(R) === 3 || max(V) === 2) return 'Degraded';
  if (max(R) === 2 || minorCount > 2) return 'Stable with debt';
  return 'Resilient';
}

export function score(state: SystemState): Score {
  const V: Issue[] = [];
  const R: Issue[] = [];
  let minorCount = 0;
  for (const rule of RULES) {
    const { V: v, R: r } = rule.rate(state);
    if (v > 0) V.push({ id: rule.id, label: rule.label, severity: v });
    if (r > 0) R.push({ id: rule.id, label: rule.label, severity: r });
    if (Math.max(v, r) === 1) minorCount++;
  }
  V.sort(worstFirst);
  R.sort(worstFirst);
  return { V, R, minorCount, tier: tierOf(V, R, minorCount) };
}
