// The health reading and its verdict: the built repairs get the verdicts agreed in docs/plans/step-5-all-paths.md.

import { describe, expect, it } from 'vitest';
import { healthQueries, readHealth, verdictOf, type Health, type HealthVerdict } from '../../server/game/health.ts';

/** Failed, provider and rejected shares of checkouts, own server errors of all requests, checkout and provider p95. */
type Measured = [failed: number, provider: number, rejected: number, serverErrors: number, checkoutSec: number, providerSec: number];

const health = ([failedCheckouts, providerFailures, rejectedCheckouts, serverErrors, checkoutSec, providerSec]: Measured): Health => ({
  checkoutsPerSec: 100,
  failedCheckouts,
  providerFailures,
  rejectedCheckouts,
  serverErrors,
  checkoutSec,
  providerSec,
  waiting: 0,
  restarts: 0,
  podsAvailable: 2,
});

// Measured 4 to 7 minutes after each action, seeds 42 and 7, in the second Stage K run.
const AFTER_ACTION: [action: string, verdict: HealthVerdict, readings: Measured[]][] = [
  ['n-root A', 'stable', [[0, 0.002, 0, 0, 0.34, 0.27], [0, 0.002, 0, 0, 0.34, 0.28]]],
  ['n-root B', 'stable', [[0, 0.002, 0, 0, 0.33, 0.28], [0, 0.003, 0, 0, 0.32, 0.27]]],
  ['n-root C', 'stable', [[0, 0.002, 0, 0, 0.35, 0.28], [0, 0.002, 0, 0, 0.34, 0.27]]],
  ['n-root D', 'stable', [[0, 0.002, 0, 0, 0.34, 0.27], [0, 0.002, 0, 0, 0.34, 0.28]]],
  ['n-A A', 'stable', [[0, 0.003, 0, 0, 0.3, 0.28], [0, 0.002, 0, 0, 0.3, 0.28]]],
  ['n-A B', 'stable', [[0, 0.002, 0, 0, 0.3, 0.27], [0, 0.002, 0, 0, 0.3, 0.28]]],
  ['n-A C', 'stable', [[0.016, 0.002, 0, 0.0081, 0.35, 0.28], [0.004, 0.002, 0, 0.0026, 0.36, 0.28]]],
  ['n-A D', 'partly-stable', [[0, 0, 0.69, 0, 0.28, 0.28], [0, 0.001, 0.673, 0, 0.28, 0.28]]],
  ['n-AA A', 'stable', [[0, 0.052, 0, 0, 5.59, 5.58], [0, 0.054, 0, 0, 5.57, 5.56]]],
  ['n-AA B', 'still-failing', [[0.761, 0.012, 0, 0.4065, 3.18, 2.3], [0.746, 0.013, 0, 0.394, 3.23, 2.3]]],
  ['n-AA C', 'stable', [[0, 0.001, 0, 0, 0.3, 0.28], [0, 0.003, 0, 0, 0.3, 0.28]]],
  ['n-AA D', 'still-failing', [[0.798, 0.01, 0, 0.4782, 4.64, 5.57], [0.793, 0.01, 0, 0.4715, 5.25, 5.57]]],
];

// Incidents 2 and 3 left as they are.
const UNTREATED: [situation: string, readings: Measured[]][] = [
  ['n-A', [[0.052, 0.002, 0, 0.0257, 2.44, 0.28], [0.106, 0.002, 0, 0.0527, 2.45, 0.28]]],
  ['n-AA', [[0.863, 0.007, 0, 0.5298, 2.49, 5.56], [0.865, 0.006, 0, 0.5306, 2.49, 5.58]]],
];

describe('verdicts', () => {
  it.each(AFTER_ACTION)('%s is %s', (_, verdict, readings) => {
    for (const reading of readings) expect(verdictOf(health(reading))).toBe(verdict);
  });

  it.each(UNTREATED)('%s left as it is still fails', (_, readings) => {
    for (const reading of readings) expect(verdictOf(health(reading))).toBe('still-failing');
  });

  const calm: Health = health([0, 0, 0, 0, 0.3, 0.28]);

  it.each<[string, Partial<Health>, HealthVerdict]>([
    ['a healthy shop', {}, 'stable'],
    ['just under 5% failing', { failedCheckouts: 0.049 }, 'stable'],
    ['5% failing', { failedCheckouts: 0.05 }, 'partly-stable'],
    ['20% failing', { failedCheckouts: 0.2 }, 'still-failing'],
    ['2% failing and slow', { failedCheckouts: 0.02, checkoutSec: 2 }, 'still-failing'],
    ['slow without failures', { checkoutSec: 2 }, 'partly-stable'],
    ['slow because the provider is', { checkoutSec: 5.6, providerSec: 5.5 }, 'stable'],
    ['other requests failing', { serverErrors: 0.3 }, 'still-failing'],
    ['just under 5% rejected', { rejectedCheckouts: 0.049 }, 'stable'],
    ['5% rejected', { rejectedCheckouts: 0.05 }, 'partly-stable'],
    ['many provider errors', { providerFailures: 0.3 }, 'stable'],
    // A crash loop: nothing is slow, everything is refused.
    ['quick refusals with no pod ready', { failedCheckouts: 1, serverErrors: 1, checkoutSec: 0.01, providerSec: null, podsAvailable: 0 }, 'still-failing'],
    ['no payment call at all and slow', { checkoutSec: 2, providerSec: null }, 'partly-stable'],
  ])('%s is %s', (_, change, verdict) => {
    expect(verdictOf({ ...calm, ...change })).toBe(verdict);
  });

  it('judges nothing without checkouts or data about them', () => {
    for (const change of [{ checkoutsPerSec: null }, { checkoutsPerSec: 0 }, { failedCheckouts: null }, { rejectedCheckouts: null }, { serverErrors: null }]) {
      expect(verdictOf({ ...calm, ...change }), JSON.stringify(change)).toBeNull();
    }
  });
});

describe('health reading', () => {
  it('asks only about the run, over the last minute', () => {
    for (const [name, query] of Object.entries(healthQueries('r-test'))) {
      expect(query, name).toContain('lab_run_id="r-test"');
      expect(query, name).toMatch(/\[60s(:5s)?\]/);
    }
  });

  it('leaves declined cards and the provider\'s errors out of the shop\'s failures', () => {
    const { failedCheckouts, serverErrors } = healthQueries('r-test');
    for (const query of [failedCheckouts, serverErrors]) {
      expect(query).toContain('http_response_status_code=~"5.."');
      expect(query).toContain('error_type!="payment_error"');
    }
  });

  it('takes each value from its own query, at the moment asked for', async () => {
    const queries = healthQueries('r-test');
    const names = Object.keys(queries) as (keyof Health)[];
    const asked: (number | undefined)[] = [];
    const reading = await readHealth(
      { query: async (expr, atMs) => (asked.push(atMs), names.findIndex((n) => queries[n] === expr)) },
      'r-test',
      5000,
    );
    expect(reading).toEqual(Object.fromEntries(names.map((name, i) => [name, i])));
    expect(asked).toEqual(names.map(() => 5000));
  });
});
