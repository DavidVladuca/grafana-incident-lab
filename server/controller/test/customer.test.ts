import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { SHOP_ROUTES, type CustomerResponse } from '../../../src/sim/api-types.ts';
import { createApi } from '../api.ts';
import { BASE_TIMING } from '../config.ts';
import { CustomerViewCache, httpPromQuery, readCustomerView, type PromQuery } from '../customer.ts';
import { Game } from '../game.ts';
import type { SimClient } from '../sim-client.ts';
import { tree } from './tree.ts';

/** A fake Prometheus answering the queries of the customer view with fixed numbers. */
function fakeProm(opts: { checkout5xx?: number; empty?: boolean } = {}): { prom: PromQuery; queries: string[] } {
  const queries: string[] = [];
  const prom: PromQuery = async (q) => {
    queries.push(q);
    if (opts.empty) return [];
    if (q.startsWith('sum by (http_route, http_response_status_code)')) {
      return [
        { labels: { http_route: '/api/products', http_response_status_code: '200' }, value: 20 },
        { labels: { http_route: '/api/checkout', http_response_status_code: '200' }, value: 3 - (opts.checkout5xx ?? 0) },
        { labels: { http_route: '/api/checkout', http_response_status_code: '503' }, value: opts.checkout5xx ?? 0 },
        { labels: { http_route: '/api/checkout', http_response_status_code: '429' }, value: 1 },
      ];
    }
    if (q.startsWith('histogram_quantile(0.5')) return [{ labels: { http_route: '/api/checkout' }, value: 0.12 }, { labels: { http_route: '/api/products' }, value: 0.03 }];
    if (q.startsWith('histogram_quantile(0.95')) return [{ labels: { http_route: '/api/checkout' }, value: 0.9 }, { labels: { http_route: '/api/products' }, value: Number.NaN }];
    if (q.startsWith('histogram_quantile(0.99')) return [{ labels: { http_route: '/api/checkout' }, value: 1.4 }];
    if (q.includes('shop_orders_placed_total')) return [{ labels: {}, value: 14.5 }];
    if (q.includes('outcome=~')) return [{ labels: {}, value: 0.25 }];
    if (q.startsWith('max(timestamp')) return [{ labels: {}, value: 1_800_000_000 }];
    return [];
  };
  return { prom, queries };
}

describe('customer view', () => {
  it('derives per-route ratios and latency from request metrics, for the run only', async () => {
    const { prom, queries } = fakeProm({ checkout5xx: 1 });
    const view = await readCustomerView(prom, 'r-20261124-120000');
    expect(view.runId).toBe('r-20261124-120000');
    expect(view.at).toBe(new Date(1_800_000_000_000).toISOString());
    expect(view.routes.map((r) => r.route)).toEqual([...SHOP_ROUTES]);
    const checkout = view.routes.find((r) => r.route === '/api/checkout')!;
    // 4 req/s in total: 2 ok, 1 server error, 1 throttled.
    expect(checkout).toMatchObject({ requestsPerSec: 4, successRatio: 0.5, serverErrorRatio: 0.25, throttledRatio: 0.25, p50Ms: 120, p95Ms: 900, p99Ms: 1400 });
    const products = view.routes.find((r) => r.route === '/api/products')!;
    expect(products).toMatchObject({ successRatio: 1, serverErrorRatio: 0, p50Ms: 30, p95Ms: 0, p99Ms: 0 }); // NaN quantile → 0
    expect(view.ordersPerMin).toBe(14.5);
    expect(view.paymentFailureRatio).toBe(0.25);
    for (const q of queries) expect(q, q).toContain('lab_run_id="r-20261124-120000"');
  });

  it('reports a healthy, silent system when there is no traffic data', async () => {
    const view = await readCustomerView(fakeProm({ empty: true }).prom, 'r-x');
    for (const r of view.routes) expect(r).toMatchObject({ requestsPerSec: 0, successRatio: 1, serverErrorRatio: 0, throttledRatio: 0 });
    expect(view.ordersPerMin).toBe(0);
  });

  it('refuses a run id that could change the query', async () => {
    await expect(readCustomerView(fakeProm().prom, 'x"} or vector(1) #')).rejects.toThrow('unexpected run id');
  });

  it('caches the view for a few seconds and per run', async () => {
    const { prom, queries } = fakeProm();
    let t = 0;
    const cache = new CustomerViewCache(prom, 5_000, () => t);
    await cache.get('r-a');
    const n = queries.length;
    t = 4_000;
    await cache.get('r-a');
    expect(queries.length).toBe(n);
    await cache.get('r-b');
    expect(queries.length).toBe(2 * n);
    t = 20_000;
    await cache.get('r-b');
    expect(queries.length).toBe(3 * n);
  });

  it('does not cache a failure', async () => {
    let fail = true;
    const prom: PromQuery = async () => {
      if (fail) throw new Error('down');
      return [];
    };
    const cache = new CustomerViewCache(prom, 5_000, () => 0);
    await expect(cache.get('r-a')).rejects.toThrow('down');
    fail = false;
    await expect(cache.get('r-a')).resolves.toMatchObject({ runId: 'r-a' });
  });
});

describe('GET /game/customer', () => {
  const sim: SimClient = {
    startRun: async () => ({ runId: 'r-test-1' }),
    putState: async () => undefined,
    setPreset: async () => undefined,
    status: async () => ({ runId: 'r-test-1', settled: true }),
    stop: async () => undefined,
    healthy: async () => true,
  };

  it('is "not running" without a game, then serves the view of the current run, and 502 when Prometheus is down', async () => {
    const game = new Game({ tree, sim, timing: BASE_TIMING, sleep: () => new Promise(() => undefined) });
    const { prom } = fakeProm();
    let promDown = false;
    const guarded: PromQuery = (q) => (promDown ? Promise.reject(new Error('Prometheus is not reachable')) : prom(q));
    const server = createApi(game, sim, new CustomerViewCache(guarded, 0));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(await (await fetch(`${base}/game/customer`)).json()).toEqual({ running: false });
      await game.start();
      const res = await fetch(`${base}/game/customer`);
      const json = (await res.json()) as CustomerResponse;
      expect(json).toMatchObject({ running: true, runId: 'r-test-1' });
      expect(JSON.stringify(json)).not.toMatch(/pod|pool|replica|instance/i);
      promDown = true;
      expect((await fetch(`${base}/game/customer`)).status).toBe(502);
    } finally {
      server.close();
    }
  });
});

// Against the running stack (obs:up): skipped when Prometheus is not reachable.
const promUrl = process.env.PROMETHEUS_URL ?? 'http://127.0.0.1:9090';
const stackUp = await fetch(`${promUrl}/-/ready`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);

describe.skipIf(!stackUp)('customer view against the running Prometheus', () => {
  it('returns a well-formed view for the newest run and an empty one for an unknown run', async () => {
    const prom = httpPromQuery(promUrl);
    const runs = await prom('topk(1, max by (lab_run_id) (timestamp(http_server_request_duration_seconds_count{lab_run_id=~"r-.*"})))');
    if (runs.length) {
      const view = await readCustomerView(prom, runs[0]!.labels.lab_run_id!);
      expect(view.routes).toHaveLength(SHOP_ROUTES.length);
      for (const r of view.routes) {
        expect(r.successRatio + r.serverErrorRatio + r.throttledRatio).toBeLessThanOrEqual(1.0001);
        expect(r.p95Ms).toBeGreaterThanOrEqual(0);
      }
    }
    const none = await readCustomerView(prom, 'r-does-not-exist');
    expect(none.routes.every((r) => r.requestsPerSec === 0)).toBe(true);
  });
});
