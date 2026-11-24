// Customer reviews, generated from what customers are experiencing right now (the customer view). Pure and seeded:
// the same view, seed and tick give the same reviews. Customers describe what they see, never causes. Reviews appear
// as conditions degrade and "back to normal" reviews appear when they recover, so they also tell the player whether
// an action helped.

import type { CustomerView, RouteExperience } from '../sim/api-types';

export type SymptomKind = 'checkout-errors' | 'slow-checkout' | 'sluggish-checkout' | 'sluggish-pages' | 'throttled' | 'slow-pages' | 'page-errors' | 'payment-failed' | 'double-charge';
export type ReviewKind = SymptomKind | 'recovered' | 'happy';

export interface Review {
  id: string;
  initials: string;
  color: string;
  /** 1–5 */
  rating: number;
  /** ms since epoch */
  createdAt: number;
  text: string;
  kind: ReviewKind;
}

/**
 * Thresholds from the plan (checkout 5xx > 2%, checkout p95 > 3 s, 429 > 1%) for the severe complaints, plus lower ones
 * for the mild "sluggish" complaints. Calibrated on real runs: a healthy shop has checkout p99 ≈ 0.4 s and page p95
 * under 0.1 s; short stalls (a pod restarting) push checkout p99 to about 1 s and page p95 to about 0.4 s, which is
 * what customers notice in the early incident, long before the errors and multi-second waits of the severe ones.
 */
export const THRESHOLDS = {
  sluggishCheckoutP99Ms: 800,
  sluggishPageP95Ms: 250,
  checkoutErrorRatio: 0.02,
  checkoutP95Ms: 3000,
  throttledRatio: 0.01,
  pageP95Ms: 1000,
  pageErrorRatio: 0.02,
  paymentFailureRatio: 0.05,
  doubleChargeFailureRatio: 0.1,
} as const;

export const TEMPLATES: Record<ReviewKind, { ratings: number[]; texts: string[] }> = {
  'checkout-errors': {
    ratings: [1, 1, 1, 2],
    texts: [
      "Can't complete checkout — it keeps failing at the final step.",
      'Checkout is unavailable right now. Tried several times, same error.',
      'Error 500 on checkout. Going to buy somewhere else.',
      "Still can't place an order. Please fix this soon!",
      'Got a "something went wrong" page when I pressed Place order.',
      'Tried three times to pay and nothing went through.',
    ],
  },
  'slow-checkout': {
    ratings: [1, 2, 2, 3],
    texts: [
      'Payment spinner runs forever and then times out.',
      'Checkout takes ages. I almost gave up waiting.',
      'Worked on the third attempt, but it was really slow.',
      'Stuck on "Processing your order" for a full minute.',
    ],
  },
  throttled: {
    ratings: [1, 2],
    texts: [
      'The site says "too many requests" when I click once.',
      'Keep getting "try again later" at checkout.',
      'Blocked with a too-many-requests message. I only tried twice!',
    ],
  },
  'sluggish-checkout': {
    ratings: [3, 3, 4, 2],
    texts: ['Checkout hung for a few seconds before it went through.', 'Took a while to place my order today, but it worked.', 'My order went through, but the last step was slow.'],
  },
  'sluggish-pages': {
    ratings: [3, 3, 2],
    texts: ['Pages hung for a moment, then loaded.', 'The site felt laggy for a minute.', 'Search was slow for a bit but works now.'],
  },
  'slow-pages': {
    ratings: [2, 2, 3],
    texts: ['Every product page takes ages to open.', 'Search results never finish loading.', 'Site is usable but very sluggish today.', 'Product pages are crawling, and the stock check takes forever.'],
  },
  'page-errors': {
    ratings: [1, 2],
    texts: ["The products page won't load at all. Just a blank screen.", 'Got a "something went wrong" page twice in a row.', 'Product availability keeps failing to load.'],
  },
  'payment-failed': {
    ratings: [1, 2],
    texts: ['Payment failed even though my card is fine.', 'My card was declined?? It works everywhere else.'],
  },
  'double-charge': {
    ratings: [1, 1],
    texts: ['Got charged twice? The order page says it failed though.', 'Money left my account but I have no order confirmation.'],
  },
  recovered: {
    ratings: [4, 5, 4],
    texts: ['Works again now. Thanks for the quick fix!', 'Back to normal for me, my order went through.', 'Checkout is fast again.'],
  },
  happy: {
    ratings: [5, 4, 5, 4],
    texts: ['Smooth checkout, parcel on its way. Thanks!', 'Fast site, found my jacket in seconds.', 'Easy order and great prices on boots.', 'Quick delivery estimate and no fuss at checkout.', 'Loved the ski goggles selection, easy to order.'],
  },
};

const COLORS = ['#5e4f80', '#4c6285', '#3f7262', '#7a5b4b', '#5a4c7c', '#8a3f5b', '#3f7a7a', '#6a5a8a', '#7a6a3f', '#3f5f8a', '#2f7a5a', '#7a5a3f'];
const FIRST = ['J', 'M', 'E', 'D', 'K', 'A', 'B', 'S', 'R', 'L', 'T', 'O', 'F', 'P', 'N', 'C', 'H', 'G'];
const LAST = ['S', 'T', 'R', 'L', 'P', 'N', 'W', 'C', 'V', 'M', 'H', 'G', 'K', 'B'];

/** mulberry32 over a string seed. */
export function rng(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const route = (view: CustomerView, r: string): RouteExperience | undefined => view.routes.find((x) => x.route === r);

export interface Symptom {
  kind: SymptomKind;
  /** 0..1, how bad it is. */
  intensity: number;
}

/** Which complaints customers have right now, and how strongly. */
export function detectSymptoms(view: CustomerView): Symptom[] {
  const out: Symptom[] = [];
  const checkout = route(view, '/api/checkout');
  const pages = view.routes.filter((r) => r.route !== '/api/checkout');
  const add = (kind: SymptomKind, intensity: number) => out.push({ kind, intensity: clamp01(intensity) });

  if (checkout && checkout.requestsPerSec > 0) {
    if (checkout.serverErrorRatio > THRESHOLDS.checkoutErrorRatio) add('checkout-errors', 0.25 + checkout.serverErrorRatio * 1.5);
    if (checkout.p95Ms > THRESHOLDS.checkoutP95Ms) add('slow-checkout', 0.25 + (checkout.p95Ms - THRESHOLDS.checkoutP95Ms) / 6000);
    else if (checkout.p99Ms > THRESHOLDS.sluggishCheckoutP99Ms) add('sluggish-checkout', 0.1 + (checkout.p99Ms - THRESHOLDS.sluggishCheckoutP99Ms) / 4000);
  }
  const throttled = Math.max(0, ...view.routes.map((r) => r.throttledRatio));
  if (throttled > THRESHOLDS.throttledRatio) add('throttled', 0.25 + throttled * 1.5);
  const slowest = Math.max(0, ...pages.filter((p) => p.requestsPerSec > 0).map((p) => p.p95Ms));
  if (slowest > THRESHOLDS.pageP95Ms) add('slow-pages', 0.25 + (slowest - THRESHOLDS.pageP95Ms) / 6000);
  else if (slowest > THRESHOLDS.sluggishPageP95Ms) add('sluggish-pages', 0.1 + (slowest - THRESHOLDS.sluggishPageP95Ms) / 3000);
  const pageErrors = Math.max(0, ...pages.map((p) => p.serverErrorRatio));
  if (pageErrors > THRESHOLDS.pageErrorRatio) add('page-errors', 0.25 + pageErrors * 1.5);
  if (view.paymentFailureRatio > THRESHOLDS.paymentFailureRatio) add('payment-failed', 0.25 + view.paymentFailureRatio * 1.5);
  if (view.paymentFailureRatio > THRESHOLDS.doubleChargeFailureRatio && checkout && checkout.serverErrorRatio > THRESHOLDS.checkoutErrorRatio) add('double-charge', 0.2 + view.paymentFailureRatio);
  return out;
}

export interface ReviewContext {
  /** Seed of the game (its id). */
  seed: string;
  /** Number of the update, so each update draws different numbers. */
  tick: number;
  now: number;
  /** Texts shown recently; templates already used are skipped while others remain. */
  recentTexts: string[];
  /** Whether customers were complaining at the previous update. */
  wasUnhealthy: boolean;
}

/** New reviews for one update of the customer view. At most `max` per update. */
export function newReviews(view: CustomerView, ctx: ReviewContext, max = 2): Review[] {
  const rand = rng(`${ctx.seed}:${ctx.tick}`);
  const symptoms = detectSymptoms(view);
  const made: Review[] = [];

  const make = (kind: ReviewKind): void => {
    const pool = TEMPLATES[kind];
    const used = new Set([...ctx.recentTexts, ...made.map((m) => m.text)]);
    const fresh = pool.texts.filter((t) => !used.has(t));
    const texts = fresh.length ? fresh : pool.texts;
    const text = texts[Math.floor(rand() * texts.length)]!;
    const initials = FIRST[Math.floor(rand() * FIRST.length)]! + LAST[Math.floor(rand() * LAST.length)]!;
    made.push({
      id: `${ctx.seed}-${ctx.tick}-${made.length}`,
      initials,
      color: COLORS[Math.floor(rand() * COLORS.length)]!,
      rating: pool.ratings[Math.floor(rand() * pool.ratings.length)]!,
      createdAt: ctx.now,
      text,
      kind,
    });
  };

  if (symptoms.length === 0) {
    // Healthy: thanks after a recovery, otherwise the occasional happy customer.
    if (ctx.wasUnhealthy) {
      for (let i = 0; i < 2; i++) make('recovered');
    } else if (rand() < 0.3) {
      make('happy');
    }
    return made;
  }
  for (const s of symptoms) {
    if (made.length >= max) break;
    if (rand() < 0.08 + 0.3 * s.intensity) make(s.kind);
  }
  return made;
}
