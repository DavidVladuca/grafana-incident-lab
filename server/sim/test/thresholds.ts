// Thresholds the tests assert against. They sit here, next to calibration.ts, so tuning the model
// does not mean rewriting tests. Tests check direction and order of magnitude, not exact numbers.

export const THRESHOLDS = {
  // Healthy baseline (calibration targets from the plan).
  baselineCheckoutP95Sec: 0.4,
  baselineErrorRate: 0.005,
  /** Checkout must exceed the 50 req/s admission limit at x5, or "rate limit below real capacity" could never be true. */
  checkoutRpsAtX5Min: 50,
  /** First OOMKilled after the deploy, at 512 MiB and x1 (minutes). */
  firstOomMinutes: [4, 6] as [number, number],
  /** At 2 GiB the first OOM comes at least this many times later. */
  firstOomRatio2GiB: 3,
};
