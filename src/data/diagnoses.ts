// The "Report issue" list: every diagnosis of the design, the same in every incident. Player-visible, so it carries
// only IDs, names and neutral descriptions, never which entry is right. IDs, categories and labels mirror
// designMeta.diagnosisDefinitions in the design JSON (checked by test/lab/diagnoses.test.ts); the lab must not import
// that file, because it holds the answers.

export interface Diagnosis {
  id: string;
  label: string;
  description: string;
}

export interface DiagnosisCategory {
  name: string;
  entries: Diagnosis[];
}

export const diagnosisCategories: DiagnosisCategory[] = [
  {
    name: 'Application / Code',
    entries: [
      {
        id: 'application.memory_leak',
        label: 'Retained request objects / memory leak',
        description: 'Memory used by finished requests is never released, so usage keeps climbing.',
      },
      {
        id: 'application.legacy_n_plus_one',
        label: 'Legacy N+1 query execution',
        description: 'One request fires many small queries instead of a single batched one.',
      },
      {
        id: 'application.payment_in_transaction',
        label: 'External call inside DB transaction',
        description: 'A call to another service is made while a database transaction is held open.',
      },
      {
        id: 'application.sql_timeout',
        label: 'Overly permissive query timeout',
        description: 'Queries are allowed to run much longer than a request can wait.',
      },
      {
        id: 'application.worker_exhaustion',
        label: 'Worker or request concurrency exhaustion',
        description: 'Every worker or request slot is busy, so new requests wait or are refused.',
      },
      {
        id: 'application.inefficient_cpu',
        label: 'Inefficient application CPU work',
        description: 'Application code burns CPU on work it could avoid.',
      },
      {
        id: 'application.non_atomic_inventory',
        label: 'Non-atomic inventory handling',
        description: 'Stock is checked and updated in separate steps, so simultaneous orders can disagree.',
      },
    ],
  },
  {
    name: 'Database',
    entries: [
      {
        id: 'database.missing_index',
        label: 'Missing composite index',
        description: 'A query filters on several columns that no index covers together.',
      },
      {
        id: 'database.connection_ceiling',
        label: 'Excessive DB connections / connection ceiling',
        description: 'Clients together ask for more connections than the database allows.',
      },
      {
        id: 'database.query_saturation',
        label: 'Query execution / CPU saturation',
        description: 'The database spends all its CPU executing queries and cannot keep up.',
      },
      {
        id: 'database.long_held_locks',
        label: 'Long-held row locks',
        description: 'Transactions hold row locks for a long time while others wait their turn.',
      },
      {
        id: 'database.pool_wait',
        label: 'Unbounded DB pool wait',
        description: 'Requests wait for a free database connection with no upper limit.',
      },
      {
        id: 'database.insufficient_capacity',
        label: 'Insufficient DB capacity',
        description: 'The database tier is too small for the sustained workload.',
      },
    ],
  },
  {
    name: 'Cache',
    entries: [
      {
        id: 'cache.ttl_stampede',
        label: 'Synchronized TTL expiry / cache stampede',
        description: 'Many cached entries expire at the same moment and lookups all fall through together.',
      },
      {
        id: 'cache.stale_availability',
        label: 'Stale inventory or availability',
        description: 'Cached stock levels lag behind the real values.',
      },
      {
        id: 'cache.redis_outage',
        label: 'Redis outage',
        description: 'The cache server is down or unreachable.',
      },
      {
        id: 'cache.low_hit_ratio',
        label: 'Low hit ratio',
        description: 'Few lookups are answered from the cache.',
      },
    ],
  },
  {
    name: 'Traffic / Resilience',
    entries: [
      {
        id: 'traffic.retry_storm',
        label: 'Aggressive retries / retry storm',
        description: 'Clients retry failed requests immediately and in bulk, adding even more load.',
      },
      {
        id: 'traffic.rate_limit_below_capacity',
        label: 'Rate limit below real capacity',
        description: 'The configured request limit is lower than what the system could handle.',
      },
      {
        id: 'traffic.spike',
        label: 'Traffic spikes / load shedding',
        description: 'Sudden surges of requests, and what gets dropped to cope with them.',
      },
      {
        id: 'traffic.unbounded_request_queue',
        label: 'Unbounded request queue',
        description: 'Requests queue without a limit, so waiting times keep growing.',
      },
    ],
  },
  {
    name: 'Infrastructure',
    entries: [
      {
        id: 'infrastructure.insufficient_replicas',
        label: 'Insufficient replica capacity',
        description: 'There are too few copies of the service for the current load.',
      },
      {
        id: 'infrastructure.memory_limit_too_small',
        label: 'Memory limit too small for current workload',
        description: 'Pods are capped at less memory than the workload normally needs.',
      },
      {
        id: 'infrastructure.replica_churn',
        label: 'Replica churn / restart loop',
        description: 'Pods are repeatedly stopped and started again.',
      },
      {
        id: 'infrastructure.unbalanced_replicas',
        label: 'Unbalanced workload across replicas',
        description: 'Some replicas receive much more work than the others.',
      },
    ],
  },
  {
    name: 'External Dependencies / Payments',
    entries: [
      {
        id: 'payment.provider_degradation',
        label: 'Provider latency or HTTP 5xx',
        description: 'The external payment provider answers slowly or with server errors.',
      },
      {
        id: 'payment.missing_guard',
        label: 'Missing circuit breaker / timeout',
        description: 'Calls to a dependency have no timeout or breaker, so its slowness spreads.',
      },
      {
        id: 'payment.failover_policy',
        label: 'Provider failover policy',
        description: 'How traffic switches to a backup provider when the main one struggles.',
      },
      {
        id: 'payment.nonidempotent_retry',
        label: 'Non-idempotent payment retries',
        description: 'Retrying a payment can charge the customer more than once.',
      },
      {
        id: 'payment.reconciliation_backlog',
        label: 'Payment reconciliation backlog',
        description: 'Payments that need manual matching with orders are piling up.',
      },
    ],
  },
];
