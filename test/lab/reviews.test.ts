import { describe, expect, it } from 'vitest';
import { SHOP_ROUTES, type CustomerView, type RouteExperience } from '../../src/sim/api-types';
import { TEMPLATES, THRESHOLDS, detectSymptoms, newReviews, type ReviewContext, type SymptomKind } from '../../src/game/reviews';

const healthyRoute = (route: string): RouteExperience => ({ route, requestsPerSec: 20, successRatio: 1, serverErrorRatio: 0, throttledRatio: 0, p50Ms: 20, p95Ms: 80, p99Ms: 120 });

function view(patch: { checkout?: Partial<RouteExperience>; products?: Partial<RouteExperience>; payment?: number } = {}): CustomerView {
  return {
    runId: 'r-test',
    at: '2026-11-24T12:00:00.000Z',
    ordersPerMin: 20,
    paymentFailureRatio: patch.payment ?? 0,
    routes: SHOP_ROUTES.map((r) => ({
      ...healthyRoute(r),
      ...(r === '/api/checkout' ? patch.checkout : {}),
      ...(r === '/api/products' ? patch.products : {}),
    })),
  };
}

const ctx = (patch: Partial<ReviewContext> = {}): ReviewContext => ({ seed: 'g-1', tick: 0, now: 1_000_000, recentTexts: [], wasUnhealthy: false, ...patch });
const kinds = (v: CustomerView) => detectSymptoms(v).map((s) => s.kind);

describe('symptoms follow the thresholds', () => {
  it('a healthy shop has no complaints', () => {
    expect(kinds(view())).toEqual([]);
  });

  it('checkout 5xx above 2% → checkout errors; at 2% or below → nothing', () => {
    expect(kinds(view({ checkout: { serverErrorRatio: THRESHOLDS.checkoutErrorRatio + 0.01 } }))).toContain('checkout-errors');
    expect(kinds(view({ checkout: { serverErrorRatio: THRESHOLDS.checkoutErrorRatio } }))).toEqual([]);
  });

  it('checkout p95 above 3 s → slow checkout (the spinner)', () => {
    expect(kinds(view({ checkout: { p95Ms: 3500 } }))).toEqual(['slow-checkout']);
    expect(kinds(view({ checkout: { p95Ms: 2900 } }))).toEqual([]);
  });

  it('429 above 1% on any route → throttled', () => {
    expect(kinds(view({ checkout: { throttledRatio: 0.05 } }))).toContain('throttled');
    expect(kinds(view({ products: { throttledRatio: 0.05 } }))).toContain('throttled');
  });

  it('short stalls (a restarting pod) give mild complaints, not the severe ones', () => {
    expect(kinds(view({ checkout: { p95Ms: 700, p99Ms: 1000 } }))).toEqual(['sluggish-checkout']);
    expect(kinds(view({ products: { p95Ms: 400 } }))).toEqual(['sluggish-pages']);
    expect(kinds(view({ checkout: { p95Ms: 400, p99Ms: 700 }, products: { p95Ms: 200 } }))).toEqual([]);
    // severe wins over mild
    expect(kinds(view({ checkout: { p95Ms: 3500, p99Ms: 5000 } }))).toEqual(['slow-checkout']);
  });

  it('slow or failing pages, and payment failures', () => {
    expect(kinds(view({ products: { p95Ms: 2500 } }))).toEqual(['slow-pages']);
    expect(kinds(view({ products: { serverErrorRatio: 0.1 } }))).toContain('page-errors');
    expect(kinds(view({ payment: 0.07 }))).toEqual(['payment-failed']);
  });

  it('charged-twice reviews need failing payments together with failing checkouts', () => {
    expect(kinds(view({ payment: 0.2 }))).not.toContain('double-charge');
    expect(kinds(view({ payment: 0.2, checkout: { serverErrorRatio: 0.1 } }))).toContain('double-charge');
  });

  it('no traffic on a route means no complaint about it', () => {
    expect(kinds(view({ checkout: { requestsPerSec: 0, serverErrorRatio: 1, p95Ms: 9000 } }))).toEqual([]);
  });

  it('intensity grows with how bad it is and stays within 0..1', () => {
    const mild = detectSymptoms(view({ checkout: { serverErrorRatio: 0.03 } }))[0]!.intensity;
    const bad = detectSymptoms(view({ checkout: { serverErrorRatio: 0.6 } }))[0]!.intensity;
    expect(bad).toBeGreaterThan(mild);
    expect(bad).toBeLessThanOrEqual(1);
  });
});

describe('reviews', () => {
  const broken = view({ checkout: { serverErrorRatio: 0.4, p95Ms: 6000 }, payment: 0.3 });

  it('are deterministic for the same seed, tick and view', () => {
    expect(newReviews(broken, ctx())).toEqual(newReviews(broken, ctx()));
    const a = JSON.stringify(Array.from({ length: 30 }, (_, i) => newReviews(broken, ctx({ tick: i }))));
    const b = JSON.stringify(Array.from({ length: 30 }, (_, i) => newReviews(broken, ctx({ tick: i, seed: 'g-2' }))));
    expect(a).not.toEqual(b);
  });

  it('only complain about what is actually wrong, and appear more often the worse it is', () => {
    const allowed = new Set<string>(['checkout-errors', 'slow-checkout', 'payment-failed', 'double-charge']);
    let bad = 0;
    let mild = 0;
    for (let i = 0; i < 200; i++) {
      const made = newReviews(broken, ctx({ tick: i }));
      expect(made.length).toBeLessThanOrEqual(2);
      for (const r of made) {
        expect(allowed.has(r.kind), r.kind).toBe(true);
        expect(r.rating).toBeLessThanOrEqual(3);
      }
      bad += made.length;
      mild += newReviews(view({ checkout: { serverErrorRatio: 0.03 } }), ctx({ tick: i })).length;
    }
    expect(bad).toBeGreaterThan(mild);
    expect(mild).toBeGreaterThan(0);
  });

  it('a healthy shop gets happy customers, never complaints', () => {
    let total = 0;
    for (let i = 0; i < 100; i++) {
      for (const r of newReviews(view(), ctx({ tick: i }))) {
        expect(r.kind).toBe('happy');
        expect(r.rating).toBeGreaterThanOrEqual(4);
        total++;
      }
    }
    expect(total).toBeGreaterThan(10);
  });

  it('thank the team once conditions recover', () => {
    const made = newReviews(view(), ctx({ wasUnhealthy: true }));
    expect(made.length).toBeGreaterThan(0);
    expect(made.every((r) => r.kind === 'recovered' && r.rating >= 4)).toBe(true);
  });

  it('avoid repeating a text while others remain', () => {
    const pool = TEMPLATES['checkout-errors'].texts;
    const recent = pool.slice(0, pool.length - 1);
    for (let i = 0; i < 60; i++) {
      for (const r of newReviews(view({ checkout: { serverErrorRatio: 0.5 } }), ctx({ tick: i, recentTexts: recent }), 1)) {
        if (r.kind === 'checkout-errors') expect(r.text).toBe(pool[pool.length - 1]);
      }
    }
  });

  it('every template kind used by a symptom exists', () => {
    const symptomKinds: SymptomKind[] = ['checkout-errors', 'slow-checkout', 'sluggish-checkout', 'sluggish-pages', 'throttled', 'slow-pages', 'page-errors', 'payment-failed', 'double-charge'];
    for (const k of symptomKinds) expect(TEMPLATES[k].texts.length).toBeGreaterThan(1);
  });
});
