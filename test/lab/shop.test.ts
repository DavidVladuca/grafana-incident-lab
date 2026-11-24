import { describe, expect, it } from 'vitest';
import type { RouteExperience } from '../../src/sim/api-types';
import { MAX_LATENCY_MS, baseLatency, paymentFails, sampleCall, serverTime } from '../../src/shop/sample';
import { rng } from '../../src/game/reviews';

const exp = (patch: Partial<RouteExperience> = {}): RouteExperience => ({ route: '/api/checkout', requestsPerSec: 20, successRatio: 1, serverErrorRatio: 0, throttledRatio: 0, p50Ms: 200, p95Ms: 400, p99Ms: 600, ...patch });

function draw(e: RouteExperience | null, n = 4000, seed = 'shop') {
  const rand = rng(seed);
  return Array.from({ length: n }, () => sampleCall(e, rand));
}
const share = (xs: { outcome: string }[], outcome: string) => xs.filter((x) => x.outcome === outcome).length / xs.length;
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.floor(q * (xs.length - 1))]!;

describe('shop calls follow the customer view', () => {
  it('without a customer view (no game, controller down) the shop is healthy and quick', () => {
    for (const s of draw(null, 200)) {
      expect(s.outcome).toBe('ok');
      expect(s.latencyMs).toBeLessThan(200);
    }
  });

  it('a route nobody is calling is healthy too', () => {
    for (const s of draw(exp({ requestsPerSec: 0, serverErrorRatio: 1 }), 100)) expect(s.outcome).toBe('ok');
  });

  it('fails with the server error share and returns too-many-requests with the 429 share', () => {
    const calls = draw(exp({ serverErrorRatio: 0.3, throttledRatio: 0.2 }));
    expect(share(calls, 'error')).toBeGreaterThan(0.26);
    expect(share(calls, 'error')).toBeLessThan(0.34);
    expect(share(calls, 'throttled')).toBeGreaterThan(0.16);
    expect(share(calls, 'throttled')).toBeLessThan(0.24);
    expect(share(calls, 'ok')).toBeGreaterThan(0.45);
  });

  it('a healthy view gives no failures', () => {
    expect(share(draw(exp()), 'ok')).toBe(1);
  });

  it('latency sits around the median and the 95th percentile of the metrics, plus network time', () => {
    const lat = draw(exp({ p50Ms: 1000, p95Ms: 4000 })).map((s) => s.latencyMs);
    expect(quantile(lat, 0.5)).toBeGreaterThan(1000);
    expect(quantile(lat, 0.5)).toBeLessThan(1300);
    expect(quantile(lat, 0.95)).toBeGreaterThan(3800);
    expect(quantile(lat, 0.95)).toBeLessThan(4400);
  });

  it('is capped so the UI stays usable', () => {
    for (const s of draw(exp({ p50Ms: 30_000, p95Ms: 60_000 }), 200)) expect(s.latencyMs).toBeLessThanOrEqual(MAX_LATENCY_MS);
  });

  it('slower metrics mean slower calls', () => {
    const fast = draw(exp({ p50Ms: 100, p95Ms: 200 })).map((s) => s.latencyMs);
    const slow = draw(exp({ p50Ms: 3000, p95Ms: 6000 })).map((s) => s.latencyMs);
    expect(quantile(slow, 0.5)).toBeGreaterThan(quantile(fast, 0.95));
  });

  it('is deterministic for the same random numbers', () => {
    expect(draw(exp({ serverErrorRatio: 0.2 }), 50, 'a')).toEqual(draw(exp({ serverErrorRatio: 0.2 }), 50, 'a'));
  });

  it('building blocks stay in range', () => {
    const rand = rng('blocks');
    for (let i = 0; i < 500; i++) {
      expect(baseLatency(rand)).toBeGreaterThanOrEqual(80);
      expect(baseLatency(rand)).toBeLessThan(160);
      expect(serverTime(exp({ p50Ms: 0, p95Ms: 0 }), rand)).toBe(0);
    }
  });

  it('payments fail with the share of failed payment attempts', () => {
    const rand = rng('pay');
    const fails = Array.from({ length: 4000 }, () => paymentFails(0.25, rand)).filter(Boolean).length / 4000;
    expect(fails).toBeGreaterThan(0.22);
    expect(fails).toBeLessThan(0.28);
    expect(paymentFails(0, rand)).toBe(false);
  });
});
