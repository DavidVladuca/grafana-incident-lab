// Thresholds the tests assert against. They sit here, next to calibration.ts, so tuning the model
// does not mean rewriting tests. Tests check direction and order of magnitude, not exact numbers.

export const THRESHOLDS = {
  // Healthy baseline (calibration targets from the plan).
  baselineCheckoutP95Sec: 0.4,
  baselineErrorRate: 0.005,
  /** Checkout must exceed the 50 req/s admission limit at x5, or "rate limit below real capacity" could never be true. */
  checkoutRpsAtX5Min: 50,
  /** First OOMKilled after the run starts, at 512 MiB and x1 (minutes). */
  firstOomMinutes: [4, 6] as [number, number],
  /** At 2 GiB the first OOM comes at least this many times later. */
  firstOomRatio2GiB: 3,

  // Evidence tests
  /** Checkout p95 just before the first restart vs. early in the run. */
  checkoutGrowsBeforeRestart: 1.1,
  /** "Normal DB latency": p95 of SELECTs under this. */
  dbNormalP95Sec: 0.1,
  /** A sequential scan on reservations: mean statement time range ("tens of ms"). */
  seqScanMeanSec: [0.02, 0.25] as [number, number],
  seqScansPerSecMin: 300,
  poolWaitHighSec: 0.5,
  /** "Moderate" and "modest" DB CPU. */
  dbCpuModestRange: [0.2, 0.7] as [number, number],
  dbCpuModestMax: 0.6,
  dbCpuRisesAbove: 0.25,
  poolUseRisesAbove: 10,
  queriesPerRequestMin: 5,
  invIndexScansPerSecMin: 1000,
  /** Individually fast spans. */
  // Each legacy lookup waits for a busy database at 5x, but stays tens of ms: small next to a 2 s checkout.
  shortSpanMs: 50,
  /** Idle-in-transaction sessions at the climb. */
  idleInTxMin: 15,
  /** The provider tail of incident 3, seconds (with a few percent of slack). */
  providerTailSec: [4, 6] as [number, number],
  guardedPaymentMaxSec: 2.001,
  cacheHitHigh: 0.9,
  cacheBurstLow: 0.8,
  backendsNearCeiling: 57,
  /** Seconds after which the incident-3 convoy has formed. */
  convoyOnsetSec: 15,
};
