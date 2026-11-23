// Every tunable number of the generator lives here. Tune this file first; change model logic only
// when calibration cannot fix a behaviour. Units are in the names (Ms, Sec, Bytes, MiB).

const MiB = 1024 * 1024;

export const CAL = {
  /** Length of one tick of the model. */
  tickSec: 5,

  // ---------------------------------------------------------------- traffic
  traffic: {
    /** Total requests per second at x1 across all routes (about 20 checkouts/s). */
    baseRps: 400,
    /** Share of each route in the baseline mix. */
    routeShare: { products: 0.6, availability: 0.25, cart: 0.1, checkout: 0.05 },
    /** Slow wobble around the mean (daily curve compressed), +-fraction. */
    wobbleAmplitude: 0.05,
    wobblePeriodSec: 1200,
    /** AR(1) noise on the arrival rate. */
    noiseSigma: 0.025,
    noiseCorrelation: 0.8,
    /** Share of checkout requests per SKU popularity class: [share of traffic, number of SKUs]. */
    skuClasses: [
      { share: 0.1, skus: 40 },
      { share: 0.3, skus: 400 },
      { share: 0.6, skus: 6000 },
    ],
    /** Items per cart for the legacy N+1 path: uniform integer range. */
    cartItems: [3, 15] as [number, number],
  },

  // -------------------------------------------------------------- topology
  topology: {
    /** Seconds from pod creation to container start (scheduling, image already present). */
    podStartSec: 3,
    /** Seconds from container start to readiness. */
    readySecDeploy: 26,
    readySecScale: 17,
    /** Seconds from "stop sending traffic" to the process being killed. In-flight requests are lost. */
    terminationGraceSec: 3,
    /** Extra surge pod allowed during a rolling update. */
    maxSurge: 1,
    /** Container restart delays after consecutive crashes (seconds). */
    restartBackoffSec: [2, 10, 20, 40, 80, 160, 300],
    /** A container that ran this long without crashing resets the backoff streak. */
    backoffResetSec: 600,
    /** Seconds from container restart to readiness. */
    readySecRestart: 12,
    /** Config rollouts reach pods spread over this long. */
    configRolloutSec: 30,
    /** Postgres restart or failover blip. */
    pgBlipSec: [10, 20] as [number, number],
    /** CREATE INDEX CONCURRENTLY duration. */
    indexBuildSec: [60, 110] as [number, number],
    /** pgBouncer / redis start-up time. */
    sidecarStartSec: 8,
  },

  // ---------------------------------------------------------------- memory
  memory: {
    /** Heap in use right after start, by release code path. */
    heapBaseMiB: { legacy: 118, 'legacy-patched': 121, 'new-leaky': 128, 'new-safe': 128 },
    /** Bytes of heap retained per handled request when the memory defect is active. */
    leakBytesPerRequest: 5600,
    /** Young generation size (heap sawtooth amplitude). */
    youngGenMiB: 16,
    /** Non-heap memory of the process (code, buffers, native). */
    nonHeapMiB: 62,
    /** Extra non-heap memory per in-flight request. */
    nonHeapPerInflightKiB: 40,
    /** Container memory limit minus this is what the runtime reports as heap limit. */
    heapLimitHeadroomMiB: 40,
    /** Bytes allocated (and collected) per request, drives minor GC frequency. */
    allocBytesPerRequest: 90 * 1024,
    /** Major GC cost: pause grows with live heap and, sharply, near the limit. */
    majorGcMsPerLiveMiB: 0.55,
    majorGcBaseMs: 4,
    /** Share of time spent in GC: base + gain * max(0, (ratio - knee) / (1 - knee)) ^ power. */
    gcShareBase: 0.012,
    gcShareGain: 0.5,
    gcShareKnee: 0.5,
    gcSharePower: 3,
    gcShareMax: 0.6,
    minorGcMs: { median: 2.2, sigma: 0.35 },
  },

  // ------------------------------------------------------------------- cpu
  cpu: {
    /** CPU limit of a pod, in cores. */
    podCores: 1,
    /** CPU milliseconds per request by route (excluding GC). */
    msPerRequest: { products: 0.45, availability: 0.6, cart: 0.5, checkout: 1.4 },
  },

  // --------------------------------------------------------------- retries
  retries: {
    /** Share of failed requests the client retries. */
    retryProbability: 0.7,
    maxAttempts: 3,
    /** Immediate retries are spread over this long after the failure. */
    immediateDelayMs: [50, 400] as [number, number],
    /** With back-off: base delay doubles per attempt, with jitter. */
    backoffBaseMs: 1500,
  },
};

export const MIB = MiB;
export type Calibration = typeof CAL;
