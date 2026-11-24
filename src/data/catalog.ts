// A neutral one-line description for each entry of the diagnosis catalog, so a player who doesn't know a term can
// look it up without it hinting at any particular incident. The same text is shown in every incident.
// Keys are the entry names from the controller's catalog; a test checks that every entry has a description.

export const catalogDescriptions: Record<string, string> = {
  // Application / Code
  'Retained request objects / memory leak': 'Memory used by finished requests is never released, so usage keeps climbing.',
  'Legacy N+1 query execution': 'One request fires many small queries instead of a single batched one.',
  'External call inside DB transaction': 'A call to another service is made while a database transaction is held open.',
  'Overly permissive query timeout': 'Queries are allowed to run much longer than a request can wait.',
  'Worker or request concurrency exhaustion': 'Every worker or request slot is busy, so new requests wait or are refused.',
  'Inefficient application CPU work': 'Application code burns CPU on work it could avoid.',
  'Non-atomic inventory handling': 'Stock is checked and updated in separate steps, so simultaneous orders can disagree.',
  // Database
  'Missing composite index': 'A query filters on several columns that no index covers together.',
  'Excessive DB connections / connection ceiling': 'Clients together ask for more connections than the database allows.',
  'Query execution / CPU saturation': 'The database spends all its CPU executing queries and cannot keep up.',
  'Long-held row locks': 'Transactions hold row locks for a long time while others wait their turn.',
  'Unbounded DB pool wait': 'Requests wait for a free database connection with no upper limit.',
  'Insufficient DB capacity': 'The database tier is too small for the sustained workload.',
  // Cache
  'Synchronized TTL expiry / cache stampede': 'Many cached entries expire at the same moment and lookups all fall through together.',
  'Stale inventory or availability': 'Cached stock levels lag behind the real values.',
  'Redis outage': 'The cache server is down or unreachable.',
  'Low hit ratio': 'Few lookups are answered from the cache.',
  // Traffic / Resilience
  'Aggressive retries / retry storm': 'Clients retry failed requests immediately and in bulk, adding even more load.',
  'Rate limit below real capacity': 'The configured request limit is lower than what the system could handle.',
  'Traffic spikes / load shedding': 'Sudden surges of requests, and what gets dropped to cope with them.',
  'Unbounded request queue': 'Requests queue without a limit, so waiting times keep growing.',
  // Infrastructure
  'Insufficient replica capacity': 'There are too few copies of the service for the current load.',
  'Memory limit too small for current workload': 'Pods are capped at less memory than the workload normally needs.',
  'Replica churn / restart loop': 'Pods are repeatedly stopped and started again.',
  'Unbalanced workload across replicas': 'Some replicas receive much more work than the others.',
  // External Dependencies / Payments
  'Provider latency or HTTP 5xx': 'The external payment provider answers slowly or with server errors.',
  'Missing circuit breaker / timeout': 'Calls to a dependency have no timeout or breaker, so its slowness spreads.',
  'Provider failover policy': 'How traffic switches to a backup provider when the main one struggles.',
  'Non-idempotent payment retries': 'Retrying a payment can charge the customer more than once.',
  'Payment reconciliation backlog': 'Payments that need manual matching with orders are piling up.',
};
