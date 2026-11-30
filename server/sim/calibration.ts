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
    /**
     * Slow wobble around the mean (daily curve compressed), +-fraction. Off: incident 2 sits close to the database's
     * capacity, so even +-5% made it fade in and out with the time at which it started.
     */
    wobbleAmplitude: 0,
    wobblePeriodSec: 1200,
    /** AR(1) noise on the arrival rate. */
    noiseSigma: 0.025,
    noiseCorrelation: 0.8,
    /** Share of catalogue listings served from the pod's own in-process memory (no database, no Redis). Browsing stays responsive when the pool is busy. */
    catalogMemoryHit: 0.85,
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
    /** With back-off, the share of failed requests retried: a client that waits seconds often gives up instead. */
    backoffRetryProbability: 0.3,
  },

  // -------------------------------------------------------------- postgres
  db: {
    /** CPU cores of Postgres by size. "large" roughly doubles capacity. */
    coresStandard: 16,
    coresLarge: 32,
    /** Network round trip per statement, ms. */
    rttMs: 0.5,
    /** Log-space sigma of statement latency. */
    sigma: 0.28,
    /** Background CPU use (autovacuum, replication), in cores. */
    backgroundCores: 0.4,
    /** CPU milliseconds per statement at idle. */
    cpuMs: {
      productsSelect: 0.9,
      seqScanReservations: 9,
      indexScanReservations: 1.3,
      // The legacy release sends each lookup as a fresh, unprepared statement: parse and plan dominate. At 5x the N+1
      // keeps the 16 cores near full and checkouts queue (the design: capacity under the peak); the large tier has room.
      inventorySelect: 2.6,
      inventoryBatchSelect: 2.4,
      cartInsert: 1.1,
      updateInventory: 1.6,
      insertOrder: 1.4,
      updateOrder: 1.2,
      begin: 0.15,
      commit: 0.8,
      rollback: 0.3,
    },
    /** I/O wait added to a sequential scan (buffer misses); not CPU, so it does not load the cores. */
    seqScanIoMs: 28,
    /** Rows touched per statement, for postgresql.rows.scanned. */
    rows: { seqScanReservations: 380000, indexScanReservations: 3, inventorySelect: 1, inventoryBatchSelect: 9, productsSelect: 24 },
    /** CREATE INDEX CONCURRENTLY adds this many cores of load while it runs. */
    indexBuildCores: 3.5,
  },

  // ------------------------------------------------------------------ cache
  cache: {
    redisMedianMs: 0.7,
    redisSigma: 0.3,
    /** All keys expire together at this interval (naive TTL). */
    ttlSec: 300,
    /** Hit ratio between refresh bursts. */
    hitSteady: 0.97,
    /** During the synchronised refresh, hit ratio drops to this for stampedeSec. */
    hitDuringStampede: 0.35,
    stampedeSec: 14,
    /** A cold cache starts at this hit ratio and warms up over warmupSec. */
    hitCold: 0.05,
    warmupSec: 90,
    /** Keys held when the cache is full; drives redis.db.keys, memory and the size of the expiry burst. */
    keys: 12000,
    bytesPerKey: 1100,
    baseMemoryMiB: 9,
  },

  // -------------------------------------------------------------- pgbouncer
  pgbouncer: {
    /** Server connections PgBouncer keeps to Postgres (default_pool_size). */
    poolSize: 24,
    /** A client waiting longer than this for a server connection is dropped (query_wait_timeout). */
    queryWaitTimeoutMs: 2000,
    /** PgBouncer prints a stats line this often. */
    statsLogSec: 60,
  },

  // -------------------------------------------------------------- admission
  admission: {
    /** Time to answer a 429 beyond the event loop, ms. */
    rejectMs: 0.4,
    /** Token bucket burst, in seconds of the limit. */
    burstSec: 1,
  },

  // ------------------------------------------------------- connection pools
  pool: {
    /** A request waiting longer than this for a pooled connection fails. */
    acquireTimeoutMs: 2000,
    /** Pools keep idle connections: open = used * factor + slack, capped at the pool size. */
    idleFactor: 1.25,
    idleSlack: 3,
    /** When Postgres is at its connection limit, this share of requests that cannot be served at once try to open a new connection and are rejected. */
    rejectAggression: 0.85,
    /** Time a failed connection attempt takes, ms. */
    rejectMs: [4, 25] as [number, number],
    /** Server connections Postgres keeps for itself and monitoring, outside max_connections for clients. */
    reservedConnections: 3,
  },

  // --------------------------------------------------------------- payments
  payment: {
    provider: {
      /** Normal provider latency. */
      medianMs: 160,
      sigma: 0.32,
      minMs: 60,
      maxMs: 2500,
      /** Intermittent 5xx even when healthy. */
      baseErrorRate: 0.002,
      /** Card declines (HTTP 402); a business outcome, not a server error. */
      declineRate: 0.012,
      /** A 5xx answers this much faster than a normal call (normal latency times this). */
      errorLatencyFactor: 0.7,
    },
    /** With timeout+breaker: payment calls are cut at this. */
    guardTimeoutMs: 2000,
    breaker: {
      /** Needs this many calls in the window before it can open. */
      minVolume: 10,
      /** Opens when this share of calls failed. */
      failureRatio: 0.5,
      openSec: 15,
      /** Probe calls let through per tick while half-open. */
      probesPerTick: 3,
    },
    /** After an ambiguous result (timeout), the provider has often charged anyway. */
    chargedDespiteTimeout: 0.5,
    /** Reconciliation drains this many pending payments per second. */
    reconcilePerSec: 0.4,
  },

  // ------------------------------------------------------------- row locks
  locks: {
    /** SKU popularity classes for checkout: share of orders and number of SKUs (doorbusters are the first class). */
    skuClasses: [
      { share: 0.2, skus: 20 },
      { share: 0.3, skus: 300 },
      { share: 0.5, skus: 6000 },
    ],
  },

  // -------------------------------------------------------------- sampling
  sampling: {
    /** Share of requests whose trace is kept (head sampling). */
    traceHead: 0.01,
    /** Extra error and 429 traces kept per tick, whole service. */
    errorTraceCapPerTick: 40,
    /** ...and at most this many per error type, so rare errors are not crowded out by common ones. */
    errorTraceCapPerType: 8,
    /** Postgres server-side event logs (refused connections, cancelled statements, long lock waits) per kind and tick. */
    pgEventLogCapPerTick: 12,
    /** A major GC pause longer than this is logged as GC pressure. */
    gcPressureLogMs: 250,
    /** Postgres statements slower than this are logged (log_min_duration_statement), only for traced requests. */
    slowStatementMs: 20,
    /** Lock waits longer than this log a "still waiting" line (deadlock_timeout). */
    lockWaitLogMs: 1000,
  },
};

export const MIB = MiB;
export type Calibration = typeof CAL;
