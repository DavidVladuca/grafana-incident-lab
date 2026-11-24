# Step 2 — Synthetic telemetry generator

Goal: a service that takes a `SystemState` (the 18 fields from the design) plus a scenario (traffic level, payment provider condition), and continuously emits the metrics, logs and traces that WinterGear would produce in that state, into the step 1 stack. Applying a new state changes the telemetry the way the real system would: a release change rolls pods, a missing index shows up as slow sequential scans, a payment call inside a transaction shows up as pinned locks.

The player opens Grafana and investigates as if 500,000 customers were using a real shop. Nothing in the telemetry reveals that it is synthetic, or what the answer is.

Step 2 does **not** include `applyAction` or the action list (step 3), the lab UI, scoring, player dashboards, or any real services (step 5). It builds the engine that turns *a given state* into telemetry, and an API to set that state.

## Definition of done

- [x] `npm run sim:up` starts the generator next to the step 1 stack; Grafana shows WinterGear traffic within 30 seconds.
- [x] On start, a new run backfills ~20 minutes of healthy history, so Grafana never opens on an empty graph.
- [x] `PUT /state` with any of the 85 states in `grafana_incident_tree_v2.json` is accepted, and the telemetry changes accordingly (with realistic transitions, not instantly).
- [x] `npm run sim:state n-CB` (dev helper) loads a design node's state and applies it.
- [x] Every metric in the catalogue below exists in Prometheus with the right labels; request logs in Loki carry trace IDs; checkout traces in Tempo have the expected span trees; histogram exemplars link to real traces.
- [x] Each of the 17 distinct evidence descriptions in the design has a passing automated test (see *Evidence tests*).
- [x] The no-giveaway test passes: no internal release ID, node ID, fault flag or words like "leak", "defect", "inject", "synthetic" in any attribute value, metric name or log body.
- [x] Same seed + same state timeline → identical telemetry (apart from wall-clock offset).
- [x] `npm run sim:smoke` passes against the running stack; `npm run build` and `npm test` pass.
- [ ] `docs/telemetry-conventions.md` contains the full metric, log and trace catalogue, and both of us agree on it. *(written; waiting for the other person to read and agree)*

## Where it fits

```
 step 3 controller / lab UI / dev CLI
             │  HTTP (control API, :4400)
             ▼
 ┌──────────────────────── telemetry-sim ────────────────────────┐
 │ SystemState + Scenario ──▶ Model (tick loop) ──▶ Emitters      │
 │                         RuntimeState (pods, heap, pools,       │
 │                         locks, cache, breaker, queues)         │
 └───────────────────────────────────┬────────────────────────────┘
                                     │ OTLP/HTTP JSON
                                     ▼
                        otel-collector :4318  (step 1, unchanged)
                                     ▼
                        Prometheus · Loki · Tempo ──▶ Grafana
```

In step 5, real services replace parts of `telemetry-sim` but emit the same names and labels, so nothing downstream changes.

## Key decisions

| Decision | Reason |
|---|---|
| **Causal model, not per-node scripts.** The generator only reads `SystemState` + `Scenario`; it never looks at design node IDs or outcomes. | 64 paths must come out of one set of rules. Scripting per node would drift from the design and could never become real behavior. |
| **One request function feeds all three signals.** Every simulated request goes through `simulateRequest()`, which returns its duration, status and phases. Metrics aggregate all of them; traces and logs are built from a sample of the *same* requests. | Metrics, logs and traces always agree, and exemplars point to traces that really match the histogram bucket. |
| **Hand-built OTLP/HTTP JSON**, no OpenTelemetry SDK | We need many resources (one per pod, plus Postgres, Redis, PgBouncer), backfilled timestamps, counter resets on restart, and deterministic IDs. The SDK assumes one process = one resource in real time. The encoder is small and `smoke.mjs` already proves the format. |
| **TypeScript run directly by Node 24** (type stripping), no build step | Shares `src/sim/contract.ts` with the lab UI. Requires erasable-only syntax (no enums, namespaces or parameter properties). |
| **Runs in Compose profile `sim`**, also runnable on the host for development | Step 3's controller and step 5's services sit on `lab-net` next to it. Host mode gives a fast edit loop. |
| **Real-time ticks** (default 5 s), wall-clock timestamps | Grafana and Prometheus expect "now". Slow processes (heap growth, lock buildup) are tuned through calibration constants, not by faking time. |
| **Request weight** (each simulated request represents *k* real ones) | Lets us show 500k-user scale without simulating every request. Counts are multiplied by *k*; latencies are not. |
| **Kubernetes fiction** (pods, deployments, OOMKilled, restarts) | The design talks about pods, rolling restarts and memory limits. |
| **Vitest** for tests | Step 3's 64-path test needs it anyway; it runs TypeScript across `src/` and `server/` without config gymnastics. |

## Concepts

| Concept | What it is | Who changes it |
|---|---|---|
| `SystemState` | The 18 configuration fields from `designMeta.states` (release, replicas, memoryMiB, indexPresent, ...). Discrete values. | The player, through actions (step 3). In step 2, set directly with `PUT /state`. |
| `Scenario` | External conditions: phase, traffic multiplier, provider condition for primary and secondary. Not something the player can fix. | The game timeline (step 3). In step 2, set with `PUT /scenario` or a preset. |
| `RuntimeState` | What evolves tick by tick: each pod's heap, uptime and restart count, pool queues, row locks held, cache age, breaker state, retry backlog, index build progress. | Only the model. Reset at the start of each run. |
| `Conditions` | Per-tick derived values: utilisation of each resource, latency distributions, error probabilities. | Computed from the three above every tick. |

### `SystemState` (in `src/sim/contract.ts`, shared)

All values below are taken from the 85 states in the design. Step 2 defines the type, a validator, and `INITIAL_STATE` (= `n-root`); actions come in step 3.

| Field | Values |
|---|---|
| `release` | `new-leaky` · `new-safe` · `legacy` · `legacy-patched` |
| `memoryLeak` | boolean (invariant: `true` only with `new-leaky`) |
| `replicas` | 2 · 4 (model accepts 1–8) |
| `memoryMiB` | 512 · 2048 |
| `indexPresent` | boolean — composite index on `reservations(sku, status)` |
| `poolPerReplica` | 12 · 20 · 24 · 45 |
| `postgresMaxConnections` | 60 · 150 |
| `pgBouncer` | boolean |
| `dbSize` | `standard` · `large` |
| `cache` | `none` · `naive-5min` |
| `admissionRps` | `null` · 50 |
| `clientBackoff` | boolean |
| `sqlTimeoutSec` | 2 · 15 |
| `restartEveryMin` | `null` · 5 |
| `paymentFlow` | `inside-transaction` · `short-transaction` |
| `paymentGuard` | `none` · `timeout+breaker` |
| `paymentIdempotency` | boolean |
| `paymentProvider` | `primary` · `secondary` |

### `Scenario`

```ts
type Scenario = {
  phase: 'baseline' | 'incident-1' | 'incident-2' | 'incident-3' | 'verification' | 'recurrence';
  trafficMultiplier: number;                 // 1 normal, 5 Black Friday
  providers: Record<'primary' | 'secondary', {
    tailLatencyMs: [number, number] | null;  // e.g. [4000, 6000] in incident 3
    errorRate: number;                       // intermittent 5xx, 0–1
  }>;
};
```

Presets: `baseline`, `incident-1` (×1, providers healthy), `incident-2` (×5), `incident-3` (×5, primary 4–6 s tail + 5xx), `verification` (same as incident 3, short), `recurrence` (×5, both providers degraded).

## The model

### Topology (what exists in the fiction)

| Service (`service.name`) | Instances | Present when |
|---|---|---|
| `shop-api` | one pod per replica, e.g. `shop-api-6d8f9c7b4-x2k9p` | always |
| `postgres` | `postgres-0` | always |
| `pgbouncer` | `pgbouncer-0` | `pgBouncer = true` |
| `redis` | `redis-0` | `cache = naive-5min` |
| `k8s-events` | n/a (log stream only) | always |

The payment providers are external: they emit nothing of their own. The player sees them only through `shop-api`'s client spans and metrics, with `server.address` = `payments-primary.example` or `payments-secondary.example`.

`shop-api` is the single release unit (it is what gets rolled back, patched or scaled). Routes:

| Route | Baseline share | Work |
|---|---|---|
| `GET /api/products` | ~60% | cache or DB read of the catalog |
| `GET /api/products/{id}/availability` | ~25% | the availability check (release-dependent) |
| `POST /api/cart` | ~10% | small DB write |
| `POST /api/checkout` | ~5% (≈ 20 req/s at ×1, ≈ 100 req/s at ×5) | availability check + inventory update + payment + order insert |

Checkout must exceed 50 req/s at ×5, otherwise the design's "rate limit to 50 req/s" action could never be "below real capacity". This is a calibration constraint, not a free choice.

### Tick loop

Every tick (default 5 s):

1. **Arrivals.** Traffic for each route = baseline × `trafficMultiplier` × a daily-curve wobble + noise, plus **retries** from the last tick's failures (immediate if `clientBackoff = false`, spread with jitter if `true`). Above `admissionRps`, checkout requests get 429s, and those also retry.
2. **Lifecycle.** Apply pending transitions (rolling deploy, pod added or removed, scheduled restart, index build progress). Kill pods whose memory exceeds `memoryMiB` (OOMKilled → restart with back-off, heap reset, counters reset).
3. **Resources.** For each resource (pod event loop and CPU, per-pod DB pool, Postgres connections, Postgres CPU, PgBouncer, row locks per SKU, provider), compute demand vs capacity. Utilisation turns into wait time with a simple queueing curve (wait grows sharply as utilisation → 1). Above capacity, queues grow from tick to tick and requests start timing out. Little's law links it all: *connections held = rate × time each request holds a connection*. That's what turns a 5 s payment call inside a transaction into an exhausted pool, without a rule written for it.
4. **Requests.** For each pod and route, draw the number of simulated requests and run each through `simulateRequest(conditions, rng)` → `{ duration, status, errorType, phases[] }`.
5. **Emit.** Aggregate all requests into metrics; build traces and logs from sampled requests; add resource-level metrics (heap, connections, locks, ...) and event logs.
6. **Feed back.** Store in-flight counts, queue lengths, failures for retries, and cache age in `RuntimeState` for the next tick.

### How each state field changes behaviour

| Field | Effect in the model |
|---|---|
| `release` | Code path. `new-*`: availability = one `SELECT` on `reservations(sku, status)`. `legacy`: N+1, one `SELECT` on `inventory` per SKU in the cart (N ≈ 3–15). `legacy-patched`: one batched `SELECT` on `inventory`. Shown to players only as `service.version`. |
| `memoryLeak` | Each request retains a small amount of heap that is never freed. Heap grows with request count; GC time rises nonlinearly as heap nears the limit; at the limit → OOMKilled. |
| `replicas` | Number of `shop-api` pods. Traffic is split across them; total DB connections = `replicas × poolPerReplica`. |
| `memoryMiB` | Container memory limit (heap limit follows). Higher → the leak takes longer to OOM, but GC pauses get longer first. |
| `indexPresent` | New release only: no index → sequential scan whose cost grows with table size and Postgres CPU load (tens of ms idle, seconds when saturated); index → ~1–2 ms. Ignored under legacy releases. |
| `poolPerReplica` | Per-pod pool cap. When in use = cap, requests wait in `pool.acquire`; waits longer than the acquire timeout fail. |
| `postgresMaxConnections` | Hard cap on server connections. Pools trying to open more get `too many clients already`. |
| `pgBouncer` | Many client connections share fewer server connections (transaction pooling). Helps with the connection ceiling, but a server connection stays pinned while a transaction is open, so it doesn't help when the payment call is inside the transaction. |
| `dbSize` | `large` roughly doubles Postgres CPU capacity. (The matching `max_connections` change is a separate field set by step 3's `applyAction`.) |
| `cache` | `naive-5min`: availability and catalog reads served from Redis; all keys expire together every 5 minutes, so there's a synchronised refresh burst (stampede) to Postgres. Hit ratio is high between bursts; data can be stale. |
| `admissionRps` | Rate limit on checkout: excess → 429. |
| `clientBackoff` | `false`: failed and 429'd requests retry immediately, multiplying load. `true`: exponential back-off with jitter. |
| `sqlTimeoutSec` | Statements longer than this are cancelled (`canceling statement due to statement timeout`). At 15 s, slow statements hold connections much longer, so queues build behind them. |
| `restartEveryMin` | Rolling restart of all pods every N minutes: heap resets, restart markers in events, in-flight checkouts aborted (abandoned payment spans, unknown payment outcomes). |
| `paymentFlow` | `inside-transaction`: `BEGIN → UPDATE inventory (row lock) → payment call → INSERT order → COMMIT`, so the connection and the SKU lock are held for the whole payment. `short-transaction`: reserve → commit → pay → confirm in a second short transaction. |
| `paymentGuard` | `timeout+breaker`: payment calls capped at 2 s; the breaker opens on a high failure ratio, so calls fail fast for a cool-down, then half-open probes. `none`: no timeout. |
| `paymentIdempotency` | `false`: retries after an ambiguous timeout can charge twice, so `payment.reconciliation.pending` grows. `true`: retries reuse the key, no double charges. |
| `paymentProvider` | Which provider's `Scenario` condition applies to payment calls. |

### Transitions when a new state is applied

`PUT /state` does not jump instantly; the generator plays out what a real change would look like.

| Change | Transition |
|---|---|
| `release`, `memoryMiB` | Rolling deploy: new ReplicaSet, pods replaced one at a time (~30 s each), new pod names, heap and counters reset, `service.version` switches pod by pod. Events: `Scaled up replica set …`, `Started container`. |
| `replicas` | Pods added (~20 s to ready) or terminated. |
| `indexPresent` false → true | `CREATE INDEX CONCURRENTLY` over ~1–2 minutes: extra Postgres CPU and I/O during the build, then scans switch to index scans. Log line on completion. |
| `postgresMaxConnections`, `dbSize` | Postgres restart or failover blip (~10–20 s of connection errors), then new limits. |
| `pgBouncer`, `cache` turned on | New instance appears, warms up (cache starts cold: miss storm, then hit ratio climbs). |
| Application config (`poolPerReplica`, `admissionRps`, `sqlTimeoutSec`, payment fields, `clientBackoff`) | Config rollout: takes effect pod by pod over ~30 s, without restarting pods. |
| `restartEveryMin` | Schedule starts at the next full interval. |
| `paymentProvider` | Switch within one tick; in-flight calls to the old provider finish. |

The generator does not apply the design's manifest rules (for example "a rollout resets replicas to 2"). That's `applyAction`'s job in step 3: the generator executes exactly the state it's given.

### Determinism and time

- One seeded PRNG per run (e.g. `xoshiro128**`), with separate streams for arrivals, latency draws, sampling and IDs, so changing one doesn't shift the others.
- A `Clock` interface: `RealClock` for normal runs, `VirtualClock` for tests and backfill.
- **Backfill.** `POST /run` first generates `backfillMinutes` (default 20, maximum 25 because of Prometheus's 30-minute out-of-order window) of `baseline` history on the virtual clock, with the **previous** release (`legacy` displayed as the old version). Then it switches to real time and rolls out the run's starting state. Incident 1's "new deployment goes live" becomes a real, visible deploy in the data.
  - Caveat: Tempo's metrics generator ignores old spans, so service-graph and span-metric panels start at "now". Player dashboards should use `shop-api`'s own HTTP metrics for rates and latency.
- All tunable numbers (baseline rates, latencies, leak rate, capacities, timeouts, sampling) live in **one file**, `server/sim/calibration.ts`, with comments saying what each one controls. Calibration targets:
  - Incident 1 at 512 MiB, ×1 traffic: first OOMKilled 4–6 minutes after the deploy.
  - At 2 GiB, the first OOM comes noticeably later than at 512 MiB.
  - Incident 3 provider tail: 4–6 s, matching the design text.
  - Healthy baseline: checkout p95 under 400 ms, error rate under 0.5%.

## Telemetry catalogue

This replaces the "full metric catalogue is written in step 2" placeholder in `docs/telemetry-conventions.md`. Names follow OpenTelemetry semantic conventions where they exist; custom names use the `shop.` prefix (application) or the receiver's own prefix (`postgresql.`, `pgbouncer.`, `redis.`). The Prometheus names follow the translation rules already in the conventions doc.

**Resource attributes**: the step 1 set, plus `k8s.namespace.name=wintergear`, `k8s.deployment.name`, `k8s.pod.name` (equal to `service.instance.id`) and `k8s.container.name`. These are not promoted to labels (`instance` already identifies the pod).

### Metrics

| Service | OTel name | Type, unit | Key attributes | Shows |
|---|---|---|---|---|
| shop-api | `http.server.request.duration` | histogram, `s`, with exemplars | `http.request.method`, `http.route`, `http.response.status_code`, `error.type` | rate, errors, p95/p99, 429s |
| shop-api | `http.server.active_requests` | updowncounter, `{request}` | `http.route` | queueing |
| shop-api | `v8js.memory.heap.used` / `v8js.memory.heap.limit` | gauge, `By` | — | heap growth vs limit |
| shop-api | `v8js.gc.duration` | histogram, `s` | `v8js.gc.type` | GC pressure |
| shop-api | `nodejs.eventloop.delay.p99` | gauge, `s` | — | event-loop stalls under GC |
| shop-api | `db.client.connection.count` | updowncounter, `{connection}` | `db.client.connection.state` (used/idle), `db.client.connection.pool.name` | pool usage |
| shop-api | `db.client.connection.max` | updowncounter, `{connection}` | pool name | pool cap |
| shop-api | `db.client.connection.pending_requests` | updowncounter, `{request}` | pool name | pool queue |
| shop-api | `db.client.connection.wait_time` | histogram, `s` | pool name | pool wait |
| shop-api | `db.client.connection.timeouts` | counter, `{timeout}` | pool name | pool acquire failures |
| shop-api | `db.client.operation.duration` | histogram, `s` | `db.operation.name`, `db.collection.name`, `error.type` | per-query latency, statement timeouts |
| shop-api | `shop.db.queries_per_request` | histogram, `{query}` | `http.route` | N+1 |
| shop-api | `http.client.request.duration` | histogram, `s` | `server.address`, `http.response.status_code`, `error.type` | provider latency, 5xx |
| shop-api | `shop.payment.attempts` | counter, `{attempt}` | `outcome` (authorized/declined/failed/timeout/unknown), `server.address` | payment correctness |
| shop-api | `shop.payment.circuit_breaker.state` | gauge, `{state}` | `server.address` (0 closed, 1 half-open, 2 open) | breaker |
| shop-api | `shop.payment.reconciliation.pending` | gauge, `{payment}` | — | double charges / unknown outcomes |
| shop-api | `shop.orders.placed` | counter, `{order}` | — | business throughput |
| shop-api | `shop.cache.requests` | counter, `{request}` | `cache.result` (hit/miss), `cache.key_group` | hit ratio, stampedes |
| shop-api | `container.memory.working_set`, `k8s.container.memory_limit` | gauge, `By` | — | memory vs limit |
| shop-api | `container.cpu.usage` | gauge, `{cpu}` | — | pod CPU |
| shop-api | `k8s.container.restarts` | updowncounter, `{restart}` | — | restarts, OOM loops |
| shop-api | `k8s.deployment.desired` / `k8s.deployment.available` | updowncounter, `{pod}` | `k8s.deployment.name` | rollouts, capacity |
| postgres | `postgresql.backends` | updowncounter, `1` (receiver unit) | `db.namespace` | connections open |
| postgres | `postgresql.connection.max` | gauge, `{connections}` (receiver unit) | — | ceiling (60/150) |
| postgres | `postgresql.activity.count` | gauge, `{connection}` | `postgresql.state` (active/idle/idle_in_transaction) | pinned transactions |
| postgres | `postgresql.connection.rejected` | counter, `{connection}` | `reason` | "too many clients" |
| postgres | `postgresql.lock.waits` | gauge, `{lock}` | `postgresql.lock.mode`, `db.collection.name` | row-lock convoys |
| postgres | `postgresql.lock.wait_time` | histogram, `s` | `db.collection.name` | lock wait duration |
| postgres | `postgresql.sequential_scans` (`{sequential_scan}`) / `postgresql.index.scans` (`{scans}`) | counter | `db.namespace`, `db.collection.name` (+ `postgresql.index.name`) | missing index vs N+1 |
| postgres | `postgresql.rows.scanned` | counter, `{row}` | `db.namespace`, `db.collection.name` | rows read by scans (not the receiver's `postgresql.rows`, which means live/dead rows) |
| postgres | `postgresql.operations` / `postgresql.commits` / `postgresql.rollbacks` | counter, `1` (receiver units) | `operation` (ins/upd), `db.namespace`, `db.collection.name` | writes, transaction outcomes |
| postgres | `postgresql.statement.timeouts` | counter, `{statement}` | — | SQL timeout |
| postgres | `system.cpu.utilization` | gauge, `1` | — | DB CPU |
| postgres | `postgresql.index.build.progress` | gauge, `1` | index name | concurrent index build |
| pgbouncer | `pgbouncer.clients` / `pgbouncer.servers` | updowncounter | `state` (active/waiting/idle) | multiplexing, pinning (the collector has no pgbouncer receiver, so these names are ours) |
| redis | `redis.clients.connected`, `redis.commands`, `redis.keys.expired`, `redis.memory.used` | mixed | — | cache health, synchronised expiry |

Names and attributes were checked against the OpenTelemetry Collector contrib receiver metadata (`postgresqlreceiver`, `redisreceiver`; there is no pgbouncer receiver) on 2026-11-23, and the receiver's name, unit and attribute names are reused where it has the metric (note `db.namespace` / `db.collection.name`, not `postgresql.table.name`). The ones the receiver lacks (`activity.count`, `lock.*`, `connection.rejected`, `statement.timeouts`, `rows.scanned`, `index.build.progress`) keep our names. Redis: `redis.clients.connected`, `redis.commands` (`{ops}/s`), `redis.keys.expired`, `redis.memory.used`, `redis.keyspace.hits` / `redis.keyspace.misses`, `redis.db.keys` are all receiver metrics.

### Logs

All logs are structured (JSON body or OTLP attributes), with `trace_id`/`span_id` whenever they belong to a request.

| Source | Examples | Volume |
|---|---|---|
| shop-api request log | `POST /api/checkout 503 4870ms`, with `http.route`, status, duration, `retry_attempt`, `user_agent` | sampled successes (~1%) + every error and 429, up to a cap per tick |
| shop-api app log | `Timed out acquiring connection from pool after 2000ms`; `payment authorization timed out after 2000ms`; `circuit breaker opened for payments-primary.example`; `provider returned 503`; `idempotency key reused, skipping duplicate charge` | per event, rate-limited |
| postgres | slow query log with plan (`Seq Scan on reservations …`, `Index Scan using …`); `FATAL: sorry, too many clients already`; `ERROR: canceling statement due to statement timeout`; `process N still waiting for ShareLock on transaction … after 1000.123 ms`; `CREATE INDEX CONCURRENTLY … completed` | per event, rate-limited |
| k8s-events | `Scaled up replica set shop-api-6d8f9c7b4 to 2`; `OOMKilled`; `Back-off restarting failed container`; `Started container shop-api`; `Rolling restart triggered by CronJob shop-api-restart` | per event |
| redis / pgbouncer | key expiry bursts, `no more connections allowed`, pool pinned warnings | per event |

### Traces

Head-sampled (~1% of simulated requests, plus every error up to a cap) so the volume stays small. Exemplars on `http.server.request.duration` only reference sampled traces. Span names follow semantic conventions (`POST /api/checkout`, `SELECT reservations`, `POST` for client calls), plus two internal spans the design's evidence names: `db.availability_check` and `pool.acquire`.

| Route / state | Span tree |
|---|---|
| availability, new release | `GET …/availability` → `pool.acquire` → `db.availability_check` → `SELECT reservations` (seq scan if no index) |
| availability, legacy | … → `db.availability_check` → N × `SELECT inventory` (each fast) |
| availability, legacy-patched | … → `db.availability_check` → 1 × `SELECT inventory` (batched) |
| any read with cache on | … → `GET` (redis, hit) — or miss → DB spans as above |
| checkout, `inside-transaction` | `POST /api/checkout` → `pool.acquire` → availability → `BEGIN` → `UPDATE inventory` (lock wait as span event) → `POST` payments (4–6 s in incident 3) → `INSERT orders` → `COMMIT` |
| checkout, `short-transaction` | … → `BEGIN` → `UPDATE inventory` → `COMMIT` → `POST` payments → `BEGIN` → `UPDATE orders` → `COMMIT` |
| checkout, `timeout+breaker` | payment span capped at 2 s with `error.type=timeout`, or no HTTP child and a `circuit_open` event when the breaker is open |
| any request, pod killed mid-flight | spans end abruptly with `error.type=aborted`; payment outcome `unknown` |
| pool exhausted / connection rejected | `pool.acquire` ends in error; no SQL spans follow |

## Control API (`telemetry-sim`, port 4400, bound to 127.0.0.1)

| Method | Path | Body / result |
|---|---|---|
| `GET` | `/health` | `200` when the tick loop is running |
| `POST` | `/run` | `{ seed?, state?, scenario?, backfillMinutes? }` → starts a new run (new `lab.run_id`, fresh `RuntimeState`, backfill) |
| `POST` | `/stop` | stops emitting |
| `GET` | `/state` | `{ runId, state, scenario, transitions: [...], runtime: { pods, heap, pools, ... } }` |
| `PUT` | `/state` | full `SystemState`; validated against the contract; `400` with reasons if invalid; returns the planned transitions |
| `PUT` | `/scenario` | full `Scenario` |
| `POST` | `/scenario/preset/{name}` | applies a preset |

`GET /state`'s `runtime` section is for us and for step 3, never for players. Nothing in the control API is reachable from Grafana.

### npm scripts

| Script | Does |
|---|---|
| `sim:up` / `sim:down` | start or stop the `telemetry-sim` container (profile `sim`; expects `obs:up` first) |
| `sim:dev` | run the generator on the host with `node --watch`, sending to `localhost:4318` |
| `sim:run [--seed N]` | `POST /run` |
| `sim:state <nodeId or file.json>` | load a state from the design JSON (dev helper; the generator itself never reads node IDs) and `PUT` it |
| `sim:scenario <preset>` | apply a scenario preset |
| `sim:smoke` | end-to-end check against the running stack (below) |
| `test` | Vitest: unit, model and evidence tests |

## Repository layout

```
src/sim/contract.ts             SystemState, Scenario, validators, presets, INITIAL_STATE (shared, both of us)
server/sim/
  main.ts                       entry: config, runner, control API
  api.ts                        control API (node:http)
  runner.ts                     current run, real-time loop, backfill
  engine.ts                     tick loop: lifecycle, arrivals, resources, simulateRequest, flush, gauges
  tsconfig.json                 Node types, erasableSyntaxOnly; included in npm run build
  calibration.ts                every tunable number
  releases.ts                   internal release → display version (from the conventions doc)
  model/
    runtime.ts                  RuntimeState, Pod, Infra
    topology.ts                 pods, deployments, lifecycle, rolling deploys, planned transitions
    memory.ts                   heap, GC, OOM
    traffic.ts                  arrival rates
    stations.ts                 queueing building block (Sakasegawa wait, queue state, Little's law)
    resources.ts                pools, PgBouncer, Postgres connections and CPU, locks, provider (per-tick solve)
    request.ts                  simulateRequest(): phases, status, connection and lock intervals
    cache.ts                    synchronised expiry, stampede, cold start
  emit/
    types.ts                    neutral telemetry records and the Sink interface (MemorySink for tests)
    registry.ts                 cumulative instruments with counter resets
    otlp.ts                     OTLP/HTTP JSON encoders
    exporter.ts                 batching, retry once, drop with a counter when the collector is down
    podMetrics.ts, requestMetrics.ts, sidecars.ts   metrics built from tick results
    traces.ts, logs.ts          spans and logs built from sampled requests
  util/rng.ts, util/clock.ts, util/ids.ts
  test/
    contract.test.ts            all 85 design states validate
    otlp.test.ts                encoder shape, cumulative histograms, counter resets, exporter
    topology.test.ts, model.test.ts, mechanisms.test.ts   transitions, queueing, Little's law, each mechanism
    evidence.test.ts            one test per design evidence description (17), plus two cross-checks
    giveaway.test.ts            forbidden strings never emitted
    determinism.test.ts         same seed → same output
    backfill.test.ts, api.test.ts
    thresholds.ts, helpers.ts
server/scripts/sim.mjs          CLI behind sim:* scripts
server/scripts/sim-smoke.mjs
server/scripts/build-simulator-dashboard.mjs   generates the dashboard below
server/observability/grafana/dashboards/internal/simulator.json   dev dashboard: every catalogue metric
```

Compose: a `telemetry-sim` service in profile `sim`, using a pinned `node:24-alpine` image (exact tag in `.env.example`), with `server/sim` and `src/sim` bind-mounted read-only, `mem_limit: 256m`, port `127.0.0.1:${SIM_PORT:-4400}:4400`, on `lab-net`, sending to `otel-collector:4318`.

## Evidence tests

The `evidence` text in the design describes what the player should find in Grafana for each scenario; there are 17 distinct descriptions (root plus 16 at stages 1–2). Each becomes a test that runs the model on a `VirtualClock` (no Docker needed) with the node's state from `designMeta.states` and its incident's scenario preset, then asserts on the emitted telemetry. Examples:

| Node | Scenario | Asserts |
|---|---|---|
| `n-root` | incident-1, ×1 | heap rises steadily per pod; GC duration rises; OOMKilled within 4–6 min; checkout spans lengthen before restarts; DB latency normal |
| `n-A` | incident-2, ×5 | `SELECT reservations` spans long with sequential scans; `pool.acquire` waits; payment span flat; seq-scan counter high, index scans low on reservations |
| `n-B` | incident-2, ×5 | `shop.db.queries_per_request` p50 ≥ 5 on checkout; many short `SELECT inventory` spans per trace; index scans, not seq scans |
| `n-C` | incident-2, ×5 | Postgres connections at 60; `too many clients already` logs; failed `pool.acquire` with no SQL span; heap still rising |
| `n-D` | incident-2, ×5 | restarts later than `n-root`; long seq-scan spans; GC pressure logs |
| `n-AA` | incident-3 | payment span 4–6 s inside `BEGIN … COMMIT`; `idle_in_transaction` climbs; pool in use = cap; DB CPU modest; lock and pool timeout logs |
| `n-AB` … `n-DD` | incident-3 | the extra detail each one adds (cache bursts, 429s + immediate retries, connection cap, heap trend, restart markers every 5 min with abandoned payment spans) |

Plus two cross-checks: with `short-transaction` in incident 3, `idle_in_transaction` stays flat; and with `timeout+breaker`, no payment span exceeds ~2 s.

These tests check direction and order of magnitude, not exact numbers. Thresholds sit next to `calibration.ts` so tuning doesn't mean rewriting tests.

## `sim:smoke` (end-to-end)

With `obs:up` and `sim:up` running:

1. `POST /run` with a fixed seed, `n-root` state, `incident-1` preset, `backfillMinutes: 5`.
2. Wait for two ticks, then check:
   - Prometheus has every metric in the catalogue that the state implies, with `job="wintergear/shop-api"` and the expected labels; data exists from the backfilled range.
   - Prometheus has at least one exemplar on `http_server_request_duration_seconds`, and its trace ID resolves in Tempo.
   - Loki has a `shop-api` request log carrying a trace ID that resolves in Tempo, and a `k8s-events` deploy log.
   - Tempo has a `POST /api/checkout` trace with `pool.acquire`, `BEGIN`, `UPDATE inventory`, payment and `COMMIT` spans in that order.
3. `PUT /state` with `n-A`, wait for the rollout, check that `service_version` changed on every pod.
4. Print a pass/fail table; exit non-zero on failure.

## Work breakdown (in order, each pushed to main when it works)

Same habits as step 1: `git pull --rebase` before every push, `npm run build` and `npm test` must pass, plus `npm run obs:smoke` (and `sim:smoke` from item 6 on) for anything under `server/`.

1. **Contract and scaffolding.** `src/sim/contract.ts` (types, validator, `INITIAL_STATE`, `Scenario` and presets); `contract.test.ts` validates all 85 design states; bump TypeScript to a version with `erasableSyntaxOnly`; add `@types/node` and Vitest; `server/sim/tsconfig.json` included in `npm run build`; `npm test`; empty `server/sim` modules. *(~half day)*
2. **OTLP plumbing.** `rng`, `clock`, `ids`, `otlp.ts`, `exporter.ts` and their unit tests; a throwaway main that sends one gauge, one span and one log so the pipe is proven end to end. *(~half day)*
3. **Runtime, topology and the control API.** Pods, rolling deploys, OOM restarts, heap and GC model, k8s metrics and events, `PUT /state`, `PUT /scenario`, `POST /run`; Compose service and `sim:*` scripts. At the end, applying `n-root` vs `n-A` shows the leak and the fix in Grafana, in memory and events only. *(~1–2 days)*
4. **Request model.** Traffic, `simulateRequest`, resources and queueing for pools, Postgres connections and CPU, locks and provider; HTTP and DB metrics; traces with sampling and exemplars; request and app logs. At the end, incidents 1–3 on the main path look right. *(~2–3 days)*
5. **Remaining mechanisms.** Cache and stampede, admission and retries, PgBouncer, statement timeout, scheduled restarts, payment guard, idempotency and failover; Postgres, PgBouncer and Redis metrics and logs; the transitions table. *(~2 days)*
6. **Backfill, tests and docs.** Backfill; evidence, giveaway and determinism tests; `sim:smoke`; the internal *Simulator* dashboard; the full catalogue in `docs/telemetry-conventions.md`; a generator section in `server/README.md`. *(~1–2 days)*

The contract (item 1) and the catalogue section of the conventions doc are shared: tell the other person before changing them. Once item 1 is in, the other person can build the lab UI against `GET`/`PUT /state` and start on player dashboards from the catalogue, without waiting for items 2–6.

## Decisions (settled before item 3)

1. **Release display names:** `legacy` → `2026.10.4`, `legacy-patched` → `2026.10.5`, `new-leaky` → `2026.11.2`, `new-safe` → `2026.11.3` (in `docs/telemetry-conventions.md` and `server/sim/releases.ts`).
2. **One API service:** a single `shop-api`.
3. **Traffic scale:** about 400 req/s at ×1 (about 20 checkouts/s), about 2,000 req/s at ×5, request weight *k* = 1.
4. **Backfill:** 20 minutes of baseline on `legacy`, then the run's starting state rolls out as a deploy.

## Where the build differs from the plan above

Found while building and verifying; the sections above were corrected where they were wrong, and this list records the rest.

- **Telemetry names.** Checked against the Collector contrib receivers: `postgresql.backends` / `connection.max` keep the receiver's units; the receiver's `postgresql.rows` means live and dead rows, so rows read by scans is `postgresql.rows.scanned`; attributes are `db.namespace` / `db.collection.name` (not `postgresql.table.name`); `postgresql.operations`, `commits` and `rollbacks` were added; there is no pgbouncer receiver. The breaker gauge's unit is `{state}` (unit `1` would have made Prometheus call it `…_ratio`). `shop.payment.reconciliation.pending` and `k8s.deployment.*` are emitted from a `shop-api-deployment` instance, not from each pod. Full list: the catalogue in `docs/telemetry-conventions.md`.
- **`lab.source` is not emitted.** The conventions asked for `lab.source=synthetic`, which contradicts the no-giveaway rule. The attribute stays defined for smoke tests only. `lab.run_id` is `r-YYYYMMDD-HHMMSS`.
- **Catalogue reads from memory.** 85% of catalogue listings are served from the pod's own memory (`traffic.catalogMemoryHit`), so browsing stays responsive while the connection pool is saturated, as the design says for Incident 2 (`n-A`: "product browsing stays mostly responsive").
- **PgBouncer waiting shows up in `pool.acquire`.** The wait for a pooler server connection is time spent obtaining a connection, so statement spans stay short (the evidence for the PgBouncer branches says availability spans stay short).
- **Postgres server-side logs do not depend on tracing.** Refused connections, cancelled statements and long lock waits are logged for every request (rate-limited); plan and per-statement logs only for sampled requests. Error traces have a per-error-type budget so rare errors are not crowded out by pool timeouts.
- **Rate-limited requests (429) are turned away before the handler runs**, so they retain nothing and do not load the pool.
- **Extra files:** `runner.ts`, `api.ts`, `engine.ts`, `model/stations.ts`, `emit/types.ts`, `emit/registry.ts`, `emit/sidecars.ts`, `server/scripts/build-simulator-dashboard.mjs` (see *Repository layout*). Vitest is pinned to 3.2.x because Vitest 5 needs Vite 6.4+ and the lab stays on Vite 5; TypeScript is 5.9 (`erasableSyntaxOnly` needs 5.8+).
- **Calibration targets as measured** (`npm test`): healthy baseline checkout p95 about 0.30 s and 5xx rate about 0.01%; first OOMKilled 5.1 minutes after the deploy at 512 MiB and about 29 minutes at 2 GiB; Incident 3 provider tail 4–6 s; checkout about 100 req/s at ×5. Per-tick CPU of the generator at ×5 is about 3% of one core (virtual time runs about 30 times faster than real time).
- **`GET /state` has `settled` and `settledAt`** (added in step 3 for the game controller): `settled` is true once the longest planned transition of the last applied state is over. It is time-based, not a pod-readiness check.
- **Not modelled:** DNS, TLS, node-level resources, autoscaling, and any state the design does not name. `GET /state`'s `runtime` section is a debugging aid, not a contract.

## Risks

- **The model drifts from the design.** Evidence tests and (in step 3) the 64-path test catch it; the generator never reads node IDs, so it can't fake a pass.
- **Unconvincing traces or logs** (mismatched timings, impossible orderings). Because all three signals come from `simulateRequest`, mismatches are bugs in one place; the smoke test checks span order.
- **Cardinality creep** (per-SKU or per-order labels). The conventions rule still applies; lock metrics are per table, not per SKU. Per-SKU detail goes in span attributes and logs.
- **CPU or memory use of the generator at ×5 with retries.** Budget: under 10% of one core and under 256 MiB at ×5. If exceeded, raise *k* instead of simulating more requests.
- **Tempo span metrics and the service graph don't backfill.** Documented above; dashboards use the HTTP metrics.
- **Giveaways** through naming (a metric called `leak_bytes`, a log saying "injected"). The giveaway test scans everything emitted.

## Out of scope for step 2

`applyAction` and the action list, the 64-path test, the game controller and incident timeline, scoring, player dashboards and alerts, the lab UI hookup, real services and k6.
