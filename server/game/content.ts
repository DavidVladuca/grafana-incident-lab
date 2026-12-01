// The story of each incident as the player reads it, by design node. Until the problem is found it describes what
// customers notice, never the cause. It lives here, not in the lab, so that the browser only gets what the player has
// reached. A node can be played once it has a story here and feedback texts in feedback/ (see playable).
import type { Recovery } from '../../src/game/session.ts';
import type { SystemState } from '../../src/sim/contract.ts';
import { changedSettings, type Setting } from './effects.ts';
import { AGREED } from './expected.ts';
import { hasFeedback } from './grade.ts';
import { situationOf, type Action, type Design } from './path.ts';

export interface StoryReview {
  initials: string;
  color: string;
  rating: number; // 1–5
  /** Seconds after the incident opened at which the review shows up; negative: it was there already. */
  atSec: number;
  text: string;
}

export interface Story {
  title: string;
  summary: string;
  impact: string;
  affects: string;
  /** How long before the incident opened the first report came in. */
  reportedBeforeSec: number;
  reviews: StoryReview[];
  /** What each repair changes, without saying what comes of it. */
  repairs: Record<Action, string>;
  /** Fixed mixed order in which the four repairs are listed, so the right one is not always in one place. */
  order: readonly Action[];
  /** Something to bear in mind while watching a repair of this incident. */
  note?: { label: string; text: string };
  /** Reviews that arrive once the shop works again; `atSec` counts from that moment. */
  reviewsAfterRecovery: StoryReview[];
  /** Shown once the incident is closed: what comes next, without naming its cause or trigger. Null after the last. */
  next: string | null;
}

// Review times follow the live run: checkout slows from about 90 s, pods first fail at about 2.5 minutes after the
// game starts and again about 5 minutes later.
const incident01: Story = {
  title: 'Checkout stalling',
  summary: 'A new release went out a few minutes ago. Some customers now say that checkout hangs or drops, then works again.',
  impact: 'Most orders still go through, but some customers have to try again.',
  affects: 'Checkout',
  reportedBeforeSec: 60,
  reviews: [
    { initials: 'HN', color: '#3f7262', rating: 5, atSec: -170, text: 'Ordered new bindings this morning. Quick and easy.' },
    { initials: 'JS', color: '#5e4f80', rating: 3, atSec: -60, text: 'Checkout felt a bit sluggish just now. Not a big deal, but it is new.' },
    { initials: 'MT', color: '#4c6285', rating: 3, atSec: 90, text: 'Placing the order took noticeably longer than last week.' },
    { initials: 'DL', color: '#7a5b4b', rating: 2, atSec: 160, text: 'My checkout froze and then the connection just dropped. The second try worked.' },
    { initials: 'KP', color: '#5a4c7c', rating: 2, atSec: 200, text: 'Long wait after pressing Place order, then nothing. Had to start over.' },
    { initials: 'RV', color: '#7a6a3f', rating: 1, atSec: 450, text: 'It happened again: fine for a while, then checkout hangs.' },
    { initials: 'AN', color: '#8a3f5b', rating: 2, atSec: 750, text: 'Third time today the site stalled on me while paying.' },
  ],
  repairs: {
    A: 'Deploy the prepared hotfix on top of the current release.',
    B: 'Redeploy the release that ran before the latest one.',
    C: 'Run twice as many copies of the application.',
    D: 'Give each pod four times as much memory.',
  },
  order: ['C', 'A', 'D', 'B'],
  reviewsAfterRecovery: [
    { initials: 'TH', color: '#2f7a5a', rating: 4, atSec: 5, text: 'Just placed an order and checkout went straight through.' },
    { initials: 'OG', color: '#7a5a3f', rating: 5, atSec: 35, text: 'Seems to be working normally again. Thanks.' },
  ],
  next: 'The winter sale begins',
};

// Review times follow the live run: the shop slows from about half a minute into the sale and requests start failing
// after about a minute; the repair takes under two minutes to show.
const incident02: Story = {
  title: 'Winter sale slowdown',
  summary: 'The winter sale has started and traffic has jumped. Customers say the shop has turned slow, and some of their requests fail.',
  impact: 'Checkout is slow and some orders fail while demand is at its highest.',
  affects: 'Checkout and browsing',
  reportedBeforeSec: 0,
  reviews: [
    { initials: 'LM', color: '#3f5f8a', rating: 5, atSec: -40, text: 'The sale prices look great. Filling my cart now!' },
    { initials: 'PA', color: '#5b4a8a', rating: 3, atSec: 40, text: 'The site got really slow as soon as the sale started.' },
    { initials: 'FK', color: '#8a3f5b', rating: 2, atSec: 70, text: 'Waited ages just to see whether my size was in stock.' },
    { initials: 'SC', color: '#6a5a8a', rating: 1, atSec: 110, text: 'Checkout spins and then shows an error. Tried twice.' },
    { initials: 'BW', color: '#3f7a7a', rating: 2, atSec: 150, text: 'Added skis to my cart and nothing happened for seconds.' },
    { initials: 'ER', color: '#3f7262', rating: 2, atSec: 210, text: 'Some pages load at once, others just hang.' },
    { initials: 'DV', color: '#7a5b4b', rating: 1, atSec: 330, text: 'Missed a deal because my order would not go through.' },
    { initials: 'NB', color: '#4c6285', rating: 1, atSec: 600, text: 'Still painfully slow. I am trying another shop.' },
  ],
  repairs: {
    A: 'Build the index in the database while the shop stays online.',
    B: 'Answer stock lookups from a cache that refreshes every five minutes.',
    C: 'Let each pod open more than twice as many database connections.',
    D: 'Turn away checkout requests above 50 per second.',
  },
  order: ['B', 'D', 'C', 'A'],
  reviewsAfterRecovery: [
    { initials: 'JM', color: '#2f7a5a', rating: 5, atSec: 5, text: 'Much snappier now. My order went through in seconds.' },
    { initials: 'AN', color: '#7a5a3f', rating: 4, atSec: 45, text: 'Whatever you did, the shop is fine again.' },
  ],
  next: 'The sale goes on',
};

// Review times follow the live run: most requests fail within a minute of the provider slowing down; after the repair
// errors are gone in about a minute and a half, while paying stays slow.
const incident03: Story = {
  title: 'Orders failing',
  summary: 'The sale was running well. Now many customers get errors, all over the shop, and paying hangs for those who get that far.',
  impact: 'Most orders fail, in the middle of the sale.',
  affects: 'The whole shop',
  reportedBeforeSec: 0,
  reviews: [
    { initials: 'MK', color: '#3f7262', rating: 5, atSec: -50, text: 'Quick checkout, picked up two jackets in the sale.' },
    { initials: 'JS', color: '#5e4f80', rating: 2, atSec: 35, text: 'Pressed Pay and it just hangs.' },
    { initials: 'RV', color: '#7a6a3f', rating: 1, atSec: 55, text: 'One error page after another.' },
    { initials: 'HN', color: '#2f7a5a', rating: 1, atSec: 80, text: 'Now I cannot even open product pages.' },
    { initials: 'KP', color: '#5a4c7c', rating: 1, atSec: 120, text: 'Tried to order five times. Nothing goes through.' },
    { initials: 'TH', color: '#8a3f5b', rating: 1, atSec: 220, text: 'The whole site seems to be down for me.' },
    { initials: 'OG', color: '#7a5b4b', rating: 1, atSec: 420, text: 'Gave up and bought the skis somewhere else.' },
  ],
  repairs: {
    A: 'Switch checkout to the prepared flow: reserve, authorize, then confirm.',
    B: 'Cut payment calls off after 2 seconds, and stop calling while most of them fail.',
    C: 'Send payments to the backup provider.',
    D: 'Run twice as many copies of the application.',
  },
  order: ['A', 'C', 'B', 'D'],
  note: { label: 'shop-api → Payment call latency p95 by provider', text: 'The payment provider is slow and sometimes fails. Judge what your change can fix.' },
  reviewsAfterRecovery: [
    { initials: 'LM', color: '#3f5f8a', rating: 4, atSec: 5, text: 'Orders go through again, though paying still takes a few seconds.' },
    { initials: 'SC', color: '#6a5a8a', rating: 4, atSec: 45, text: 'The shop is back. Payment is slow but it works.' },
  ],
  next: null,
};

/** By design node. */
export const stories: Record<string, Story> = {
  'n-root': incident01,
  'n-A': incident02,
  'n-AA': incident03,
};

const SUMMARY = 'Watch the change in Grafana and close the incident once the signals have settled, or skip ahead.';

/** Where each setting shows that its change has taken effect; null: another line covers it. */
const SETTING_CHECKS: Record<Setting, (next: SystemState) => Recovery['checks'][number] | null> = {
  release: () => ({ label: 'Kubernetes → Version per pod', text: 'Only pods of the new version serve; the old ones go.' }),
  memoryLeak: () => null,
  replicas: (next) => ({ label: 'Kubernetes → Pods desired vs available', text: `${next.replicas} pods are ready.` }),
  memoryMiB: (next) => ({ label: 'Kubernetes → Memory working set vs limit', text: `Every pod has the new limit of ${next.memoryMiB} MiB.` }),
  indexPresent: () => ({ label: 'PostgreSQL → Index build progress', text: 'The new index is built, which takes a minute or two.' }),
  poolPerReplica: (next) => ({ label: 'shop-api → Pool connections used vs size', text: `Each pod's pool has the new size of ${next.poolPerReplica}.` }),
  postgresMaxConnections: (next) => ({ label: 'PostgreSQL → Backends vs maximum connections', text: `The maximum is ${next.postgresMaxConnections}.` }),
  dbSize: () => ({ label: 'PostgreSQL → Database CPU', text: 'After a short switchover, the database runs on the bigger tier.' }),
  pgBouncer: () => ({ label: 'PostgreSQL → PgBouncer clients by state', text: 'The pooler has clients.' }),
  cache: () => ({ label: 'PostgreSQL → Redis hits and misses per second', text: 'The cache serves hits.' }),
  paymentProvider: () => ({ label: 'shop-api → Payment call latency p95 by provider', text: 'Payment calls go to the other provider.' }),
  admissionRps: () => configCheck,
  clientBackoff: () => configCheck,
  sqlTimeoutSec: () => configCheck,
  paymentFlow: () => configCheck,
  paymentGuard: () => configCheck,
  paymentIdempotency: () => configCheck,
  restartEveryMin: (next) => ({
    label: 'Kubernetes → Cluster events',
    text: next.restartEveryMin === null ? 'The restart schedule is removed.' : `The restart schedule is created; the first restart comes ${next.restartEveryMin} minutes later.`,
  }),
};
const configCheck = { label: 'Kubernetes → Cluster events', text: 'Every pod applies the new configuration (ConfigApplied).' };

const overview = {
  label: 'WinterGear overview → Server error share',
  text: 'With shop-api → Checkout latency, it shows how the shop is doing now.',
};

/** How to follow a repair in Grafana, built from the settings it changes, so it says nothing about the outcome. */
export function watchOf(node: string, prev: SystemState, next: SystemState): Recovery {
  const lines = changedSettings(prev, next).flatMap((setting) => SETTING_CHECKS[setting](next) ?? []);
  const unique = [...new Map(lines.map((l) => [l.text, l])).values()];
  const note = stories[node]?.note;
  return { summary: SUMMARY, checks: [...unique, overview, ...(note ? [note] : [])] };
}

/**
 * Whether a repair that leads to `target` can be applied: the incident it opens has a story, feedback texts and agreed
 * verdicts, or it ends the game on a node the design has assessed. Other repairs still say they are not available yet.
 */
export function playable(design: Design, target: string): boolean {
  if (situationOf(design, target)) return Object.hasOwn(stories, target) && hasFeedback(target) && Object.hasOwn(AGREED, target);
  return !!design.nodes[target]?.assessment;
}
