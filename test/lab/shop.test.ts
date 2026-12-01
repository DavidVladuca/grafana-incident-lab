// The shop follows the telemetry: the reading per endpoint, and how the shop's requests fare by it.

import { describe, expect, it } from 'vitest';
import type { RouteMetrics, Series } from '../../server/game/metrics.ts';
import { readShop, SHOP_ROUTES, shopQueries } from '../../server/game/shop.ts';
import type { RouteHealth, ShopReading } from '../../src/game/session.ts';
import { draw, latencyMs } from '../../src/shop/traffic.ts';

const series = (labels: Record<string, string>, value: number): Series => ({ labels, value });
const responses = (route: string, status: number, perSec: number) => series({ http_route: route, http_response_status_code: String(status) }, perSec);

/** A metrics store that answers the three shop queries. */
const metrics = (answers: { responses?: Series[]; p50?: Series[]; p95?: Series[] }): RouteMetrics => {
  const q = shopQueries('r-test');
  return {
    series: async (expr) => answers[(Object.keys(q) as (keyof typeof q)[]).find((k) => q[k] === expr)!] ?? [],
  };
};

describe('the shop reading', () => {
  it('asks only about the run, over a short window, by endpoint', () => {
    for (const [name, query] of Object.entries(shopQueries('r-test'))) {
      expect(query, name).toContain('lab_run_id="r-test"');
      expect(query, name).toContain('[30s]');
      expect(query, name).toContain('http_route');
    }
  });

  it('reads failures, rejections and latency of each endpoint apart', async () => {
    const reading = await readShop(
      metrics({
        responses: [
          responses('/api/checkout', 200, 20),
          responses('/api/checkout', 402, 5),
          responses('/api/checkout', 503, 60),
          responses('/api/checkout', 502, 5),
          responses('/api/checkout', 429, 10),
          responses('/api/products', 200, 100),
        ],
        p50: [series({ http_route: '/api/checkout' }, 2), series({ http_route: '/api/products' }, 0.05)],
        p95: [series({ http_route: '/api/checkout' }, 3), series({ http_route: '/api/products' }, 0.2)],
      }),
      'r-test',
    );
    // A declined card is the shop working; the provider's errors are failures the customer sees.
    expect(reading.checkout).toEqual({ failed: 0.65, rejected: 0.1, p50Sec: 2, p95Sec: 3 });
    expect(reading.products).toEqual({ failed: 0, rejected: 0, p50Sec: 0.05, p95Sec: 0.2 });
    expect(reading.cart).toBeNull();
    expect(Object.keys(reading).sort()).toEqual([...SHOP_ROUTES].sort());
    expect(SHOP_ROUTES.sort()).toEqual(['availability', 'cart', 'checkout', 'products']);
  });
});

describe('a request of the shop', () => {
  const healthy: RouteHealth = { failed: 0, rejected: 0, p50Sec: 0.1, p95Sec: 0.4 };
  const reading = (change: Partial<ShopReading> = {}): ShopReading => ({ products: healthy, availability: healthy, cart: healthy, checkout: healthy, ...change });

  it('takes as long as requests do: half under the median, 95% under the 95th percentile', () => {
    expect(latencyMs(healthy, 0.5)).toBeCloseTo(100);
    expect(latencyMs(healthy, 0.95)).toBeCloseTo(400);
    expect(latencyMs(healthy, 0)).toBeCloseTo(60);
    expect(latencyMs(healthy, 1)).toBeCloseTo(500);
    expect(latencyMs({ ...healthy, p95Sec: 0 }, 0.9)).toBeGreaterThanOrEqual(100);
  });

  /** Draws many requests with an even spread of random numbers. */
  const many = (r: ShopReading | null, routes: Parameters<typeof draw>[1]) => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const results = Array.from({ length: 4000 }, () => draw(r, routes, random));
    const share = (outcome: string) => results.filter((x) => x.outcome === outcome).length / results.length;
    return { results, failed: share('failed'), rejected: share('rejected') };
  };

  it('fails and is turned away as often as the endpoint', () => {
    const checkout = many(reading({ checkout: { ...healthy, failed: 0.3, rejected: 0.5 } }), ['checkout']);
    expect(checkout.failed).toBeCloseTo(0.3, 1);
    expect(checkout.rejected).toBeCloseTo(0.5, 1);
    expect(many(reading(), ['checkout']).failed).toBe(0);
  });

  it('waits for the slowest endpoint it needs, and fails with any of them', () => {
    const slow = reading({ availability: { failed: 0.4, rejected: 0, p50Sec: 2, p95Sec: 2.5 } });
    const page = many(slow, ['products', 'availability']);
    expect(Math.min(...page.results.map((r) => r.delayMs))).toBeGreaterThan(1000);
    expect(page.failed).toBeCloseTo(0.4, 1);
    // The browsing endpoint alone is untouched.
    expect(many(slow, ['products']).failed).toBe(0);
  });

  it('works when there is no reading, or the endpoint has none', () => {
    for (const r of [null, reading({ cart: null })]) {
      const calm = many(r, ['cart']);
      expect(calm.failed + calm.rejected).toBe(0);
      expect(Math.max(...calm.results.map((x) => x.delayMs))).toBeLessThan(300);
    }
  });
});
