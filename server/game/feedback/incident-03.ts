// What the player reads after reporting a problem in Incident 3 (design node n-AA); see texts.ts for the rules. The
// lock-waits panel barely moves in this incident, so the evidence rests on traces, session states and lock wait time.
import { feedbackFor, type Authored } from './texts.ts';
import type { FeedbackItem } from '../../../src/game/diagnose.ts';

const TRACES = 'shop-api → Slow successful requests';
const SESSIONS = 'PostgreSQL → Sessions by state';

const correct: Authored = {
  headline: 'Correct: you found the root cause',
  summary:
    'Checkout calls the payment provider in the middle of a database transaction. While the provider takes seconds to answer, the transaction stays open and keeps both a pooled connection and the lock on the stock row it has just updated. At sale traffic every connection is soon held by a checkout that is only waiting, and the whole shop queues behind them.',
  sections: [
    {
      title: 'The evidence that proves it',
      items: [
        { label: TRACES, text: 'In a checkout that succeeded, a payment call of several seconds sits between BEGIN and COMMIT.' },
        { label: SESSIONS, text: 'Most connections sit idle in a transaction: open, and doing nothing in the database.' },
        { label: 'PostgreSQL → Lock wait time p95', text: 'Waiting for a stock row grows to over two seconds, and statements are cancelled.' },
        { label: 'PostgreSQL → Database CPU', text: 'The database is almost idle. Its connections are held, not used.' },
      ],
    },
    {
      title: 'Why the other signals were not the cause',
      items: [
        { label: 'The slow provider', text: 'The trigger. A slow call should delay one checkout, not the whole shop.' },
        { label: 'Waiting for connections and locks', text: 'Both follow from keeping them while waiting for the provider.' },
        { label: 'Retries', text: 'A reaction to the failures, which adds to the load.' },
        { label: 'Database size', text: 'It has plenty of CPU to spare.' },
      ],
    },
  ],
};

const close: Record<string, Authored> = {
  'database.long_held_locks': {
    headline: 'Close: locks are held for long, but ask why',
    summary: 'Updates of stock rows wait for seconds and some are cancelled. Taking the lock is quick; whoever holds it keeps it far longer than its database work needs.',
    sections: [
      { title: 'Pay a bit more attention to', items: [{ text: 'What the holder of a lock is doing while the others wait.' }] },
      {
        title: 'Check these',
        items: [
          { label: TRACES, text: 'Open a slow checkout and read its steps in order.' },
          { label: SESSIONS, text: 'See which state most connections are in.' },
        ],
      },
    ],
  },
  'database.pool_wait': {
    headline: 'Close: you are on a symptom, not the root cause',
    summary: 'Every connection of the pods is taken and requests wait until they give up. Meanwhile the database is nearly idle.',
    sections: [
      { title: 'Pay a bit more attention to', items: [{ text: 'Why connections are not handed back when the database has so little to do.' }] },
      {
        title: 'Check these',
        items: [
          { label: SESSIONS, text: 'See what the connections are doing, or not doing.' },
          { label: TRACES, text: 'Open a slow checkout and see where its time goes.' },
        ],
      },
    ],
  },
  'payment.provider_degradation': {
    headline: 'Close: that is the trigger, not the cause',
    summary: 'The payment provider really is slow, and that is not yours to fix. The question is why its slowness stops the whole shop, product pages included.',
    sections: [
      { title: 'Pay a bit more attention to', items: [{ text: 'What else a checkout keeps busy for as long as it waits for the provider.' }] },
      {
        title: 'Check these',
        items: [
          { label: TRACES, text: 'Open a slow checkout and see what surrounds the payment call.' },
          { label: SESSIONS, text: 'Compare with the time before the provider slowed down.' },
        ],
      },
    ],
  },
  'payment.missing_guard': {
    headline: 'Close: a guard would limit the damage, but it is not the root',
    summary: 'Nothing cuts a slow payment call short, and a limit would help. Each call that is allowed through would still weigh on the whole shop for as long as it lasts.',
    sections: [
      { title: 'Pay a bit more attention to', items: [{ text: 'What a request keeps occupied for as long as its payment call runs.' }] },
      {
        title: 'Check these',
        items: [
          { label: TRACES, text: 'Open a slow checkout and see what surrounds the payment call.' },
          { label: SESSIONS, text: 'See which state most connections are in.' },
        ],
      },
    ],
  },
  'payment.nonidempotent_retry': {
    headline: 'Close: a real risk, but not what stops the shop',
    summary: 'Failed requests are retried, and nothing protects a retried payment from being charged twice. That is a risk worth fixing, and retries add load, but they did not start this.',
    sections: [
      { title: 'Pay a bit more attention to', items: [{ text: 'What the first slow payment calls do to everyone else.' }] },
      {
        title: 'Check these',
        items: [
          { label: 'WinterGear overview → Requests per second', text: 'See that traffic climbs only after requests start to fail.' },
          { label: TRACES, text: 'Open a slow checkout and read its steps in order.' },
        ],
      },
    ],
  },
};

const lookElsewhere: FeedbackItem[] = [
  { label: 'WinterGear overview', text: 'Find when errors began, and which latency rose at that moment.' },
  { label: 'shop-api → Logs and traces', text: 'Compare a request that failed with a slow one that succeeded.' },
  { label: 'PostgreSQL', text: 'See what the database connections are doing while requests wait.' },
];

const noCache = { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: no cache is in use.' };

const ruledOut: Record<string, FeedbackItem> = {
  'application.memory_leak': { label: 'shop-api → Heap used vs limit', text: 'The heap stays level through the trouble.' },
  'application.legacy_n_plus_one': { label: 'shop-api → Queries per request', text: 'Checkout sends no more queries than before; most requests fail before sending any.' },
  'application.sql_timeout': { label: 'PostgreSQL → Statement timeouts', text: 'Some updates are cut off by the timeout, but they spent that time waiting for a lock, not running.' },
  'application.worker_exhaustion': { label: 'shop-api → CPU usage per pod', text: 'Requests pile up while they wait for something else. The pods are no busier than before.' },
  'application.inefficient_cpu': { label: 'shop-api → CPU usage per pod', text: 'The pods use the same CPU as before the trouble.' },
  'application.non_atomic_inventory': { label: 'shop-api → Errors per second by type', text: 'The errors are timeouts and failed payments, not disagreements about stock.' },
  'database.missing_index': { label: 'PostgreSQL → Sequential vs index scans', text: 'Lookups use their index and stay quick.' },
  'database.connection_ceiling': { label: 'PostgreSQL → Backends vs maximum connections', text: 'Connections stay below the limit of the database and none are rejected.' },
  'database.query_saturation': { label: 'PostgreSQL → Database CPU', text: 'The database is doing less than before: its CPU drops.' },
  'database.insufficient_capacity': { label: 'PostgreSQL → Database CPU', text: 'The database is almost idle, so a bigger one would not help.' },
  'cache.ttl_stampede': noCache,
  'cache.stale_availability': noCache,
  'cache.redis_outage': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: the shop is not using a cache, so none can be down.' },
  'cache.low_hit_ratio': { label: 'shop-api → Cache hit ratio', text: 'The panel is empty: there are no cache lookups to miss.' },
  'traffic.retry_storm': { label: 'WinterGear overview → Requests per second', text: 'Requests do climb, but only after they start failing: it is a reaction. Find what made the first ones fail.' },
  'traffic.rate_limit_below_capacity': { label: 'WinterGear overview → Throttled share (429)', text: 'No requests are being throttled.' },
  'traffic.spike': { label: 'WinterGear overview → Requests per second', text: 'The shop carried the sale traffic without trouble until now.' },
  'traffic.unbounded_request_queue': { label: 'shop-api → Connection wait timeouts', text: 'The waiting has a limit: requests give up after about two seconds. Find what keeps them waiting.' },
  'infrastructure.insufficient_replicas': { label: 'shop-api → CPU usage per pod', text: 'The pods have CPU to spare. Their requests are waiting, not working.' },
  'infrastructure.memory_limit_too_small': { label: 'shop-api → Memory working set vs limit', text: 'The pods use less than half of their memory limit.' },
  'infrastructure.replica_churn': { label: 'Kubernetes → Cluster events', text: 'No pod has been killed or restarted during the trouble.' },
  'infrastructure.unbalanced_replicas': { label: 'shop-api → Pool connections used vs size', text: 'Both pods are under the same pressure.' },
  'payment.failover_policy': { label: 'shop-api → Payment call responses', text: 'All payment calls go to the main provider; no switching is going on that could be at fault.' },
  'payment.reconciliation_backlog': { label: 'shop-api → Payments awaiting reconciliation', text: 'Unmatched payments are not piling up.' },
};

export const incident03 = feedbackFor({ correct, close, lookElsewhere, ruledOut });
