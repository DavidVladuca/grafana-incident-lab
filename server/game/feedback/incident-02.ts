// What the player reads after reporting a problem in Incident 2 (design node n-A); see texts.ts for the rules.
import { feedbackFor, type Authored } from './texts.ts';
import type { FeedbackItem } from '../../../src/game/diagnose.ts';

const correct: Authored = {
  headline: 'Correct: you found the root cause',
  summary:
    'The new release looks up stock in the reservations table by product and status, and no index covers those two columns together. Every lookup reads the whole table. Normal traffic hid this; at five times the traffic, the connections of each pod stay busy with slow lookups and other requests wait until they give up.',
  sections: [
    {
      title: 'The evidence that proves it',
      items: [
        { label: 'shop-api → Database time by query', text: 'During the sale the stock lookup on reservations takes many times more database time than all other queries together.' },
        { label: 'PostgreSQL → Sequential vs index scans', text: 'Full reads of reservations rise about fivefold with the sale, and no lookup on that table uses an index.' },
        { label: 'PostgreSQL → Rows scanned per second', text: 'Hundreds of millions of rows are read each second from one table to answer a few hundred lookups.' },
        { label: 'PostgreSQL → PostgreSQL logs', text: 'The slow statements are those lookups, each with a sequential scan in its plan.' },
        { label: 'shop-api → Requests waiting for a connection', text: 'All connections of a pod are in use, and requests queue until they time out.' },
      ],
    },
    {
      title: 'Why the other signals were not the cause',
      items: [
        { label: 'The sale', text: 'The traffic only exposes the fault. With the index, the same traffic is served easily.' },
        { label: 'Waiting for connections', text: 'A result of connections being held by slow lookups.' },
        { label: 'Database CPU', text: 'Higher than before, but far from its limit.' },
        { label: 'Lookup time', text: 'The lookups were already slow before the sale; there were just far fewer of them.' },
      ],
    },
  ],
};

const close: Record<string, Authored> = {
  'database.pool_wait': {
    headline: 'Close: you are on a symptom, not the root cause',
    summary: 'Requests really are queuing for database connections, and many give up. Connections only run short when those in use are not handed back quickly.',
    sections: [
      {
        title: 'Pay a bit more attention to',
        items: [{ text: 'What the connections are busy doing, and how much of that the sale added.' }],
      },
      {
        title: 'Check these',
        items: [
          { label: 'shop-api → Database time by query', text: 'Compare the queries. One takes far more of the database’s time than all the rest.' },
          { label: 'PostgreSQL → PostgreSQL logs', text: 'Read which statements the database reports as slow, and their plans.' },
        ],
      },
    ],
  },
  'database.query_saturation': {
    headline: 'Close: the database is working hard, but ask why',
    summary: 'The database does far more work during the sale and its CPU rises with it. It is not out of CPU, and the kind of work is the clue.',
    sections: [
      {
        title: 'Pay a bit more attention to',
        items: [{ text: 'How much the database has to read to answer one request.' }],
      },
      {
        title: 'Check these',
        items: [
          { label: 'PostgreSQL → Rows scanned per second', text: 'Compare the tables with the number of requests each one serves.' },
          { label: 'shop-api → Database time by query', text: 'Find the query that takes most of the database’s time.' },
        ],
      },
    ],
  },
  'traffic.spike': {
    headline: 'Close: that is the trigger, not the cause',
    summary: 'The sale brought about five times the traffic, and the trouble starts with it. The shop should be able to carry this load, so something in it does not cope.',
    sections: [
      {
        title: 'Pay a bit more attention to',
        items: [{ text: 'Which part of a request is expensive when there are this many of them.' }],
      },
      {
        title: 'Check these',
        items: [
          { label: 'shop-api → Database connections', text: 'See where requests spend their time waiting.' },
          { label: 'PostgreSQL → Rows scanned per second', text: 'Look for a table that is read far more than its traffic explains.' },
        ],
      },
    ],
  },
};

const lookElsewhere: FeedbackItem[] = [
  { label: 'WinterGear overview', text: 'Find when latency and errors rose, and what changed at that moment.' },
  { label: 'shop-api → Database connections', text: 'Follow what requests are waiting for.' },
  { label: 'PostgreSQL', text: 'Compare how much work the database does now with how many requests it serves.' },
];

const noCache = { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: no cache is in use.' };

const ruledOut: Record<string, FeedbackItem> = {
  'application.memory_leak': { label: 'shop-api → Heap used vs limit', text: 'The heap of the running pods stays level through the sale.' },
  'application.legacy_n_plus_one': { label: 'shop-api → Queries per request', text: 'A checkout sends the same handful of queries as before the sale.' },
  'application.payment_in_transaction': { label: 'shop-api → Payment call latency p95', text: 'Payment calls return as quickly as before, so they are not what changed.' },
  'application.sql_timeout': { label: 'PostgreSQL → Statement timeouts', text: 'The panel is empty: no query runs long enough to be cut off.' },
  'application.worker_exhaustion': { label: 'shop-api → CPU usage per pod', text: 'Requests pile up while they wait for something else. The pods themselves have room to work.' },
  'application.inefficient_cpu': { label: 'shop-api → CPU usage per pod', text: 'The pods have CPU to spare; the time is spent waiting.' },
  'application.non_atomic_inventory': { label: 'shop-api → Errors per second by type', text: 'The errors are timeouts and a few failed payments, not disagreements about stock.' },
  'database.connection_ceiling': { label: 'PostgreSQL → Backends vs maximum connections', text: 'Connections stay below the limit of the database and none are rejected.' },
  'database.long_held_locks': { label: 'PostgreSQL → Lock waits', text: 'Only the odd session waits for a lock, while hundreds of requests are stuck.' },
  'database.insufficient_capacity': { label: 'PostgreSQL → Database CPU', text: 'The database uses less than half of its CPU, so its size is not what holds requests back.' },
  'cache.ttl_stampede': noCache,
  'cache.stale_availability': noCache,
  'cache.redis_outage': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: the shop is not using a cache, so none can be down.' },
  'cache.low_hit_ratio': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: there are no cache lookups to miss.' },
  'traffic.retry_storm': { label: 'WinterGear overview → Requests per second', text: 'Traffic is high but holds steady; it does not snowball from repeated requests.' },
  'traffic.rate_limit_below_capacity': { label: 'WinterGear overview → Throttled share (429)', text: 'No requests are being throttled.' },
  'traffic.unbounded_request_queue': { label: 'shop-api → Connection wait timeouts', text: 'The waiting has a limit: requests give up after about two seconds. Find what keeps them waiting.' },
  'infrastructure.insufficient_replicas': { label: 'shop-api → CPU usage per pod', text: 'The pods have CPU to spare. More copies would queue for the same database.' },
  'infrastructure.memory_limit_too_small': { label: 'shop-api → Memory working set vs limit', text: 'The running pods use less than half of their limit, even during the sale.' },
  'infrastructure.replica_churn': { label: 'Kubernetes → Cluster events', text: 'No pod has been killed or restarted since the sale began.' },
  'infrastructure.unbalanced_replicas': { label: 'shop-api → Pool connections used vs size', text: 'Both pods are under the same pressure.' },
  'payment.provider_degradation': { label: 'shop-api → Payment call latency p95', text: 'The payment provider answers as quickly as before.' },
  'payment.missing_guard': { label: 'shop-api → Payment call latency p95', text: 'No slow dependency is spreading its delay to the shop.' },
  'payment.failover_policy': { label: 'shop-api → Payment call responses', text: 'The main payment provider is healthy, so there is nothing to fail over from.' },
  'payment.nonidempotent_retry': { label: 'shop-api → Payment outcomes', text: 'Payment results look normal for this much traffic; nothing points to repeated charges.' },
  'payment.reconciliation_backlog': { label: 'shop-api → Payments awaiting reconciliation', text: 'Unmatched payments are not piling up.' },
};

export const incident02 = feedbackFor({ correct, close, lookElsewhere, ruledOut });
