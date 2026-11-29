// What the player reads after reporting a problem in Incident 1 (design node n-root). Which verdict a diagnosis gets
// comes from the design JSON; only the words are here. Rules: a close or wrong text never names the answer, and every
// claim about the telemetry must match what the generator emits for this incident. Panel names are those of
// server/scripts/build-player-dashboards.mjs.
import type { FeedbackItem, FeedbackSection } from '../../../src/game/diagnose.ts';

export interface Authored {
  headline: string;
  summary: string;
  sections: FeedbackSection[];
}

const correct: Authored = {
  headline: 'Correct: you found the root cause',
  summary:
    'The new release keeps data from requests that have already finished. Memory use climbs with traffic until a pod hits its limit, is killed and starts again, and then the climb starts over.',
  sections: [
    {
      title: 'The evidence that proves it',
      items: [
        { label: 'shop-api → Heap used vs limit', text: 'The heap rises steadily under traffic and only falls when a pod restarts.' },
        { label: 'shop-api → Garbage collection time', text: 'Collection takes a growing share of time as less memory can be freed.' },
        { label: 'Kubernetes → Cluster events', text: 'OOM kills and restarts begin after the new version is rolled out.' },
      ],
    },
    {
      title: 'Why the other signals were not the cause',
      items: [
        { label: 'Restarts', text: 'They are the result of pods running out of memory.' },
        { label: 'Slow checkout and errors', text: 'Requests suffer while a pod struggles, then fails and restarts.' },
        { label: 'Database and payments', text: 'Neither explains a heap that keeps growing.' },
      ],
    },
  ],
};

const close: Record<string, Authored> = {
  'infrastructure.replica_churn': {
    headline: 'Close: that is happening, but it is not the root cause',
    summary: 'Pods really are being restarted, and customers feel it. A restart is a reaction to something, though.',
    sections: [
      {
        title: 'Pay a bit more attention to',
        items: [{ text: 'What happens inside a pod in the minutes before it is stopped. Which resource moves the same way every time?' }],
      },
      {
        title: 'Check these',
        items: [
          { label: 'Kubernetes → Cluster events', text: 'Read the reason given for each restart, and when the first one appeared.' },
          { label: 'shop-api → Pods', text: 'Compare the resource graphs just before and just after a restart.' },
        ],
      },
    ],
  },
  'database.pool_wait': {
    headline: 'Close: you are on a symptom, not the root cause',
    summary: 'Requests can end up waiting for a connection when the application slows down. The wait does not start in the database.',
    sections: [
      {
        title: 'Pay a bit more attention to',
        items: [{ text: 'The application pods themselves. What changes in them over time, from the moment the new version went out?' }],
      },
      {
        title: 'Check these',
        items: [
          { label: 'PostgreSQL → Database CPU', text: 'See whether the database is actually under pressure.' },
          { label: 'shop-api → Pods', text: 'Follow each pod over the last 15 to 30 minutes.' },
        ],
      },
    ],
  },
};

/** Where to go after any wrong answer. */
const lookElsewhere: FeedbackItem[] = [
  { label: 'WinterGear overview', text: 'Find when latency and errors started to rise, and what changed just before.' },
  { label: 'Kubernetes → Cluster events', text: 'Read what has been happening to the application since then.' },
  { label: 'shop-api → Pods', text: 'Look for a graph that behaves differently now than it did when things were healthy.' },
];

/** Why each wrong answer does not fit, and how to see that in Grafana. */
const ruledOut: Record<string, FeedbackItem> = {
  'application.legacy_n_plus_one': { label: 'shop-api → Queries per request', text: 'Checkout sends only a handful of queries per request, not many small ones.' },
  'application.payment_in_transaction': { label: 'PostgreSQL → Lock waits', text: 'Payment calls are quick and transactions are not queuing behind them.' },
  'application.sql_timeout': { label: 'PostgreSQL → Statement timeouts', text: 'Queries are not running long, so the timeout is not what hurts.' },
  'application.worker_exhaustion': { label: 'shop-api → Requests in flight', text: 'A shortage of request slots would not explain why the trouble builds up and comes back in cycles.' },
  'application.inefficient_cpu': { label: 'shop-api → CPU usage per pod', text: 'The pods have plenty of CPU to spare.' },
  'application.non_atomic_inventory': { label: 'shop-api → Errors per second by type', text: 'Nothing points to orders disagreeing about stock.' },
  'database.missing_index': { label: 'PostgreSQL → Database CPU', text: 'The database is lightly loaded at this traffic level.' },
  'database.connection_ceiling': { label: 'PostgreSQL → Backends vs maximum connections', text: 'Connections stay well below the limit and none are rejected.' },
  'database.query_saturation': { label: 'PostgreSQL → Database CPU', text: 'The database has plenty of CPU left.' },
  'database.long_held_locks': { label: 'PostgreSQL → Lock waits', text: 'Transactions are not waiting on each other.' },
  'database.insufficient_capacity': { label: 'PostgreSQL → Database CPU', text: 'The database is far from its capacity.' },
  'cache.ttl_stampede': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: no cache is in use.' },
  'cache.stale_availability': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: stock levels are not served from a cache.' },
  'cache.redis_outage': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: the shop is not using a cache, so none can be down.' },
  'cache.low_hit_ratio': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: there are no cache lookups to miss.' },
  'traffic.retry_storm': { label: 'WinterGear overview → Requests per second', text: 'Traffic has no surge of repeated requests.' },
  'traffic.rate_limit_below_capacity': { label: 'WinterGear overview → Throttled share (429)', text: 'No requests are being throttled.' },
  'traffic.spike': { label: 'WinterGear overview → Requests per second', text: 'Traffic is at its normal level.' },
  'traffic.unbounded_request_queue': { label: 'shop-api → Requests in flight', text: 'A growing queue is not what sets off this trouble.' },
  'infrastructure.insufficient_replicas': { label: 'shop-api → CPU usage per pod', text: 'The traffic is normal and the pods are not busy. More copies would run the same code.' },
  'infrastructure.memory_limit_too_small': {
    label: 'shop-api → Memory working set vs limit',
    text: 'Ask whether normal work really needs more than the limit. A bigger limit helps only in that case; otherwise it just delays the next failure.',
  },
  'infrastructure.unbalanced_replicas': { label: 'shop-api → Pods', text: 'Both pods receive a similar share of the work.' },
  'payment.provider_degradation': { label: 'shop-api → Payment call latency p95', text: 'The payment provider is answering normally.' },
  'payment.missing_guard': { label: 'shop-api → Payment call latency p95', text: 'No slow dependency is spreading its delay to the shop.' },
  'payment.failover_policy': { label: 'shop-api → Payment call responses', text: 'The main payment provider is healthy, so there is nothing to fail over from.' },
  'payment.nonidempotent_retry': { label: 'shop-api → Payment outcomes', text: 'Payment results do not point to retries as the source of the trouble.' },
  'payment.reconciliation_backlog': { label: 'shop-api → Payments awaiting reconciliation', text: 'Unmatched payments are not piling up.' },
};

function wrong(diagnosisId: string): Authored | undefined {
  const reason = ruledOut[diagnosisId];
  return (
    reason && {
      headline: 'Not this one: look somewhere else',
      summary: 'The telemetry does not support this as the cause of the incident.',
      sections: [
        { title: 'Why it does not fit', items: [reason] },
        { title: 'Where to look instead', items: lookElsewhere },
      ],
    }
  );
}

export const incident01 = { correct: () => correct, close: (id: string) => close[id], wrong };
