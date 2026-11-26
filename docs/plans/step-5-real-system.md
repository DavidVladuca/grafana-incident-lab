# Step 5 — Real system: WinterGear on Kubernetes with k6 traffic

Goal: a second backend for the game in which every fault and every fix is real. A real Node shop API with a real memory leak runs in real pods with real memory limits; a real PostgreSQL holds real row locks and refuses real connections; a mock payment provider really slows down; k6 sends real traffic. The metrics, logs and traces come from standard instrumentation and collector receivers, not from a model. The design asks for exactly this: "All fault and fix effects must come from real simulated application behavior" (`designMeta.rules`).

The generator from step 2 stays. Both backends implement the **same control API** (`POST /run`, `GET`/`PUT /state`, `PUT /scenario`, presets, `settled`), so the controller, the lab UI, the dashboards and the customer view work with either one without changes. The generator remains the fast, deterministic backend for development and tests; the real system is the full-fidelity backend for play sessions and for checking that the model tells the truth.

Step 5 does **not** change the game logic, the tree, scoring, the lab UI or the player dashboards. It only adds a backend, and fixes the generator or the catalogue where the real system shows they were wrong.

## Definition of done

- [ ] `npm run real:up` creates a local Kubernetes cluster, deploys WinterGear and its load generator, and connects the cluster's telemetry to the step 1 stack. `npm run lab:up -- --backend real` starts a game against it; `--backend sim` (the default) keeps today's behaviour.
- [ ] The real backend implements the control API exactly as `telemetry-sim` does (same paths, bodies, validation errors, `settled` semantics). A contract test runs the same requests against both backends.
- [ ] All 18 `SystemState` fields and all 22 actions are real operations on the cluster, the database or the load generator, as listed in *How each state field becomes real*. Nothing is faked with a flag that only changes telemetry.
- [ ] Every metric, log and span in `docs/telemetry-conventions.md` is emitted by the real system with the same name, unit and labels, or the catalogue is corrected (with the generator) and the change is recorded.
- [ ] The live evidence suite (the 17 evidence descriptions written as PromQL, LogQL and TraceQL checks) passes against the real backend, and still passes against the generator.
- [ ] A parity report puts the key numbers of both backends side by side for every evidence node (time to first OOM, pool wait, seq-scan latency, lock waits, payment span lengths, error ratios), and the calibration targets from step 2 hold on the real system within the stated tolerances.
- [ ] The live giveaway scan finds no internal release ID, node ID, fault flag or forbidden word in any Prometheus label value, Loki stream or Tempo attribute of a real run, including Kubernetes events, image names, pod labels and Postgres logs.
- [ ] Nothing from the lab's own machinery (operator, load generator, cluster collector) is visible to players: no pods, events, logs or metrics from the `lab-system` namespace reach the stack.
- [ ] One full game played in the browser against the real backend along the Resilient path, plus one along an Outage path, with screenshots of Grafana during each incident.
- [ ] `npm run real:smoke` passes, and `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke` still pass.

## Where it fits

```
 lab UI ──▶ game-controller ──(control API)──▶ telemetry-sim :4400    (backend "sim", unchanged)
                             └─(control API)──▶ lab-operator  :4410   (backend "real", new)
                                                     │ Kubernetes API, SQL, admin endpoints
                     ┌───────────────── kind cluster ┴───────────────────────────────┐
                     │ namespace wintergear (what players see)                         │
                     │   shop-api ×N ── pgbouncer? ── postgres     redis?              │
                     │      └─ payments-primary.example / payments-secondary.example  │
                     │ namespace lab-system (never visible)                            │
                     │   lab-operator · k6 · otel-agent (k8s + kubelet + logs + SQL)   │
                     └──────────────────────────────┬──────────────────────────────────┘
                                                    │ OTLP
                                                    ▼
                                    otel-collector (step 1, Compose) ──▶ Prometheus · Loki · Tempo
```

## Key decisions

| Decision | Reason |
|---|---|
| **Run WinterGear on a real local Kubernetes cluster (kind)**, with the observability stack staying in Compose. | The design's world is Kubernetes: pods, rolling deploys, OOMKilled, memory limits, replicas, a CronJob restart. A real cluster gives all of these for free, with real events, and the catalogue's `k8s.*` and `container.*` metrics come from the collector's standard `k8s_cluster`, `kubeletstats` and `k8sobjects` receivers. Faking Kubernetes on Compose would mean writing a second simulator. |
| **The real backend is a new service, `lab-operator`, that implements `telemetry-sim`'s control API.** It reconciles a `SystemState` into the cluster. | The controller and everything after it stay untouched; switching backends is one URL. The control API becomes a written contract (`docs/backend-api.md`), tested against both. |
| **Both backends stay.** `sim` is the default for development, tests and quick games; `real` is for full-fidelity sessions and for calibrating the model. | Real runs are slow (real index builds, real rollouts) and need a lot of memory. The generator's evidence tests run in seconds without Docker. |
| **One shop-api code base, four release images.** Each release is an image built from the same code with its behaviour baked in at build time, **tagged with its display version** (`wintergear/shop-api:2026.11.2`). | A release change is a real image rollout with a new ReplicaSet, and Kubernetes events read `Pulling image "wintergear/shop-api:2026.11.2"`, which is realistic and gives nothing away. An env var such as `RELEASE=new-leaky` would leak through the pod spec. |
| **shop-api is Node 24 with OpenTelemetry auto-instrumentation** (HTTP, `pg`, Redis, `undici`) plus runtime metrics and a few manual instruments for `shop.*`. | The catalogue already uses Node runtime names (`v8js.*`, `nodejs.eventloop.*`), and auto-instrumentation produces the semantic-convention HTTP and DB telemetry the dashboards query. |
| **Postgres telemetry from the collector**: the `postgresql` receiver for its standard metrics, the `sqlquery` receiver for the ones it lacks (activity by state, lock waits, index build progress, rows scanned), and log-derived counters (the `count` connector on Postgres logs) for refused connections and statement timeouts. | Postgres doesn't count refusals or timeouts itself; its logs do. All names stay those of the catalogue. |
| **No backfill on the real system; a warm-up instead.** `POST /run` starts the cluster on the previous release (`legacy`, shown as `2026.10.4`) at baseline traffic, waits `warmupMinutes` (default 10), then rolls out the starting state. `lab:fresh` + warm-up replaces the generator's 20-minute backfill. | Real data can't be written into the past. Mixing synthetic history with real data under the same labels would be a giveaway the moment the two looked different. |
| **Traffic is measured, not assumed.** Item 1 is a capacity spike on both of our machines. Target: the generator's mix (400 req/s at ×1, 2,000 at ×5). Fallback: keep checkout at its absolute rates (about 20/s at ×1, 100/s at ×5) and scale browsing down. | Checkout above 50 req/s at ×5 is a hard design constraint (the 50 req/s rate limit must be "below real capacity"). Browsing volume is not. |
| **The payment providers are one mock service with two deployments**, reached by the shop as `payments-primary.example` and `payments-secondary.example` (CoreDNS rewrite), with the same `POST /chaos` controls the scenario uses. They emit no telemetry. | Same fiction as the generator: an external dependency seen only through the shop's client spans. |
| **Everything the lab runs for itself lives in `lab-system`**, and the cluster's collector only collects from `wintergear`. | k6 restarts, operator logs or collector pods in Grafana would break the fiction instantly. |

## How each state field becomes real

| Field | Real implementation | Applied by the operator as |
|---|---|---|
| `release` | four images from one code base: `legacy` (N+1 on `inventory`), `legacy-patched` (one batched query), `new-leaky` (one query on `reservations(sku,status)` + retained debug objects per request), `new-safe` (same query, no retention) | Deployment image change → rolling update |
| `memoryLeak` | the `new-leaky` image's request handler keeps a reference to a per-request debug object in a module-level list | follows `release` (invariant) |
| `replicas` | Deployment `replicas` | scale |
| `memoryMiB` | container `resources.limits.memory`; Node's heap limit derived from it (`--max-old-space-size`) | Deployment patch → rolling update |
| `indexPresent` | `CREATE INDEX CONCURRENTLY reservations_sku_status_idx` on a seeded `reservations` table (size set by calibration so a sequential scan costs tens of ms idle) | SQL; `settled` waits for `pg_stat_progress_create_index` to finish |
| `poolPerReplica` | `pg` pool `max` | ConfigMap → app reloads config |
| `postgresMaxConnections` | `max_connections` | `ALTER SYSTEM` + Postgres restart (a real blip) |
| `pgBouncer` | a PgBouncer Deployment in transaction-pooling mode; shop-api's DB host switches to it | create/delete + ConfigMap |
| `dbSize` | Postgres pod CPU (and memory) limits: `standard` vs `large` | StatefulSet patch → restart |
| `cache` | a Redis Deployment; the shop caches availability and catalogue reads with one shared 5-minute expiry (so keys expire together) | create/delete + ConfigMap |
| `admissionRps` | token-bucket limiter on `POST /api/checkout`, shared across pods through the limit divided by the replica count | ConfigMap |
| `clientBackoff` | the k6 script retries failed and 429'd requests immediately, or with exponential back-off and jitter; it reads the setting from the operator every few seconds | operator config endpoint |
| `sqlTimeoutSec` | `statement_timeout` on the app's connections | ConfigMap |
| `restartEveryMin` | a CronJob in `wintergear` that runs `kubectl rollout restart deployment/shop-api` | create/delete CronJob |
| `paymentFlow` | two checkout code paths: payment inside `BEGIN … COMMIT` holding the `inventory` row lock, or reserve → commit → pay → confirm | ConfigMap for the flag; the `short-transaction` path ships with the restructure action's rollout, as in `applyAction` |
| `paymentGuard` | a 2 s timeout plus a circuit breaker around the provider client | ConfigMap |
| `paymentIdempotency` | idempotency keys on payment calls; the mock provider de-duplicates them | ConfigMap |
| `paymentProvider` | provider base URL | ConfigMap |

**Scenario:** `trafficMultiplier` sets k6's arrival rates (k6 runs with its REST API enabled so the rate can change without a restart; if the executor in use can't change rate live, the operator restarts the k6 Job at the new rate and the plan records it). Provider conditions go to each mock provider's `/chaos`.

**Config reloads** go through a mounted ConfigMap that the app watches. Kubernetes refreshes mounted ConfigMaps on its own sync period (up to about a minute), which produces the generator's "config reaches pods one by one" behaviour for real.

## `lab-operator`

A small Node service in `lab-system` with a service account limited to the `wintergear` namespace, plus SQL access to Postgres and HTTP access to the mock providers and k6.

- `PUT /state`: diff the new state against the current one, plan the operations (rollout, scale, SQL, sidecar create/delete, config change), return them as `transitions` (same shape as the generator), then run them in a sensible order (for example: create PgBouncer and wait for ready before pointing shop-api at it).
- `GET /state`: the current `SystemState`, `Scenario`, `transitions`, and `settled` = every rollout complete, every pod ready, no index build running, no sidecar starting. `runtime` is filled from the Kubernetes API (pods, versions, restarts), for us only, as in the generator.
- `POST /run`: new `lab.run_id`; reset the database by recreating it from a seeded template database (`CREATE DATABASE … TEMPLATE shop_seed`, seconds instead of minutes); delete Redis, PgBouncer and the CronJob; deploy `legacy` at `INITIAL_STATE`'s other values; start k6 at baseline; warm up; roll out the requested starting state.
- `lab.run_id` reaches every signal through the cluster collector's resource processor, which the operator updates on each run (the collector reloads its config).

## Telemetry sources

| Signal | Source | Notes |
|---|---|---|
| shop-api HTTP, DB client, runtime | OpenTelemetry Node SDK in the app, OTLP to the cluster agent | verify each name and unit against the catalogue; the pool metrics (`db.client.connection.*`) come from the `pg` instrumentation in recent versions, otherwise from a small manual instrument |
| `shop.*` | manual instruments in the app | names as in the catalogue |
| traces | SDK, head sampling at the catalogue's rate, errors always kept (parent-based sampler plus an error-keeping span processor in the agent) | `pool.acquire` and `db.availability_check` are manual spans |
| shop-api logs | structured JSON (pino) with `trace_id`/`span_id`, through the OTel logs bridge | request log sampling as in the catalogue |
| Postgres metrics | `postgresql` + `sqlquery` receivers in the agent | custom names as in the catalogue |
| Postgres logs | pod logs via the `filelog` receiver; `log_min_duration_statement` and `auto_explain` give slow queries with plans; lock waits from `log_lock_waits` | the `count` connector turns refusals and timeouts into metrics |
| Redis | `redis` receiver | already aligned with the catalogue |
| PgBouncer | its admin console through the `sqlquery` receiver if that works with PgBouncer's console, otherwise `pgbouncer_exporter` scraped and renamed in the agent | names as in the catalogue |
| `k8s.*`, `container.*` | `k8s_cluster` and `kubeletstats` receivers, `k8sattributes` processor | `service.instance.id` = pod name; `service.name` from the `app` label |
| `k8s-events` | `k8sobjects` receiver watching events in `wintergear` only | `service.name=k8s-events` |

**Resource attributes and labels** must match `docs/telemetry-conventions.md` exactly. Pod labels, annotations, ConfigMap names, image names and Postgres object names must all be neutral (`app=shop-api`, `shop-api-config`, `reservations_sku_status_idx`): they surface in events and attributes.

## Live checks (run against either backend)

1. **Contract test** (`test/backend/contract.test.ts`): the same control API requests against both backends; same validation errors, same response shapes.
2. **Live evidence suite** (`npm run evidence:live -- --backend real [--node n-AA]`): for each of the 17 evidence descriptions, start a run at that node's state and scenario, wait for it to develop, then assert with PromQL, LogQL and TraceQL. The assertions are the step 2 evidence tests rewritten as queries; both versions live next to each other so they can't drift. A full pass takes a long time on the real backend (minutes per node), so it runs on demand, not on every push.
3. **Parity report** (`npm run parity`): runs the evidence nodes on both backends and writes `docs/parity-report.md` with the key numbers side by side and whether each calibration target holds.
4. **Live giveaway scan** (`npm run giveaway:live`): lists every label value in Prometheus, every stream and structured metadata key in Loki, and the attributes of sampled Tempo traces for the current run, and checks them against the step 2 word list, internal release IDs and node IDs.
5. **`real:smoke`**: like `sim:smoke`, against the real backend.

When the real system and the generator disagree, the real system wins: fix the generator's model or calibration, and record it in the step 2 plan's "Where the build differs". The evidence descriptions in the tree stay the reference for both.

## Repository layout

```
server/real/
  shop-api/                 Node app: routes, release behaviours, pool, cache, limiter, payment client, OTel setup
    Dockerfile              build arg selects the release behaviour; tags are display versions
  payments-mock/            mock provider with /chaos and idempotency de-duplication
  operator/                 lab-operator: control API, reconciler, k8s and SQL clients
  loadgen/                  k6 scripts (route mix, retries, back-off), config polling
  db/                       schema, seed generator (template database), calibration of table sizes
  k8s/                      manifests: namespaces, shop-api, postgres, pgbouncer, redis, payments, cronjob, RBAC, otel-agent, k6
  kind-config.yaml          cluster config, pinned node image
server/scripts/real.mjs     real:up / real:down / real:smoke / real:images (build and load images into kind)
test/backend/               contract test, live evidence suite, giveaway scan, parity
docs/backend-api.md         the control API both backends implement
docs/parity-report.md       generated
```

Tools pinned in `server/.env.example`: kind, kubectl, the kind node image, Postgres, PgBouncer, Redis, k6, the collector contrib image for the in-cluster agent (same version as the Compose collector), Node. `real.mjs` checks the installed kind and kubectl versions and stops with a clear message if they're missing.

## Work breakdown (in order, each pushed to main when it works)

1. **Capacity spike (done on machine A, see *Spike results*; machine B still has to run `npm run real:spike`).** A throwaway kind cluster with a minimal Node API and Postgres, k6 at the target rates, on both of our machines. Measure CPU, memory and achieved rates; decide the traffic levels and the Docker Desktop memory requirement. Record the results in this plan. *(~1 day; gate: if neither machine can reach checkout 100 req/s, stop and decide together)*
2. **Cluster and telemetry plumbing (done: `npm run real:up -- --dummy`).** `kind-config`, namespaces, the in-cluster agent with k8s receivers forwarding to the Compose collector, `lab-system` excluded, `real:up`/`real:down`. Kubernetes metrics and events of a dummy Deployment show up in Grafana with the right names and labels. *(~1–2 days)*
3. **shop-api, Postgres and the mock provider, incident 1 slice (done: `npm run real:smoke`).** The four release images, schema and seed, the leak, OTel instrumentation, the mock provider, k6 baseline traffic. The operator with `POST /run` (template reset, warm-up), `PUT /state` for `release`, `replicas` and `memoryMiB`, `settled`. Gate: a real OOMKilled within the calibration window at 512 MiB, visible in Grafana exactly as in the generator; incident 1's evidence checks pass live. *(~3–4 days)*
4. **Incidents 2 and 3 (mechanisms done and checked at ×1 with `npm run real:smoke:mech`; see *Item 4*).** Index build, pool sizes, `max_connections` with a real restart, DB tier, PgBouncer, the payment code paths, guard, idempotency, failover, provider chaos, ×5 traffic. Postgres receivers, `sqlquery` metrics and log-derived counters. *(~4–5 days)*
5. **Remaining mechanisms (done and checked with `npm run real:smoke:controls`; see *Item 5*).** Redis cache with synchronised expiry, rate limiter, client back-off in k6, SQL timeout, the restart CronJob. *(~2 days)*
6. **Backend switch and contract (done; see *Item 6*).** `docs/backend-api.md`, the contract test, `lab:up --backend`, controller pointed at either backend by config only. *(~1 day)*
7. **Live checks and calibration.** Live evidence suite, live giveaway scan, parity report; calibrate the real system to the targets, then fix the generator wherever the real system showed it was wrong. *(~3–5 days)*
8. **Docs and playthroughs.** `server/README.md` "Real backend" section, CLAUDE.md, a Resilient and an Outage game in the browser on the real backend with screenshots. *(~1 day)*

Items 2–5 sit in `server/real/`. Once item 3 is in, the other person can take item 7's live evidence suite against the generator in parallel, since it doesn't need the real backend to be complete.

Before every push: `git pull --rebase`, `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke`, and from item 3 on `npm run real:smoke` for anything under `server/real/`.

## Decisions (settled before item 2)

1. **kind**, not Docker Desktop's built-in Kubernetes. Pinned in `server/.env.example`; `real:*` scripts use the installed kind if it has the pinned version, otherwise a checksum-verified copy in `server/real/.tools/` (git-ignored).
2. **Traffic levels: the generator's full mix**, 400 req/s at ×1 and 2,000 req/s at ×5 (checkout 20/s and 100/s). Measured on machine A (below). Fallback if machine B can't do it: `x5-half` (1,000 req/s, checkout kept at 100/s), which is the same plan with browsing scaled down.
3. **Memory budget.** Measured steady state is about 3 GiB of Docker memory for the whole lab (stack plus cluster plus k6) at ×5. What can exceed that is a leaking release at a large limit (four replicas at 2 GiB can grow to 8 GiB). Requirement: **Docker Desktop memory of at least 7 GiB** (enough for incident 1: two replicas at 512 MiB), **10 GiB recommended** for all paths. `real:up` stops below 7 GiB and warns below 10 GiB. Revisit after item 3 has measured the real leak's footprint; if the 4×2 GiB leak paths still don't fit, cap the game length on those paths rather than shrinking limits players can see.
4. **Warm-up: 10 minutes** of baseline on the legacy release before the starting state.
5. **Who takes what.** One person on `server/real/` (items 1–5), the other on the backend contract and the live checks (items 6–7).

## Spike results

`npm run real:spike` creates a throwaway kind cluster (`lab-spike`: one node, kindest/node v1.36.4), a minimal Node API (4 routes with the same database work per request as shop-api will do, checkout on the healthy short-transaction path with a 120–300 ms stand-in for the payment provider), Postgres 18.7 with 5,000 SKUs and 200,000 reservations, and k6 2.4.0 in the cluster in an open model (constant arrival rate, so a slow system can't slow the load down). It samples CPU and memory per container every 10 s and prints achieved rates, dropped iterations and failures. `--case x1|x5|x5-otel|x5-half|x5-lite`, `--seconds`, `--keep`.

**Machine A** (Windows 11, 15.3 GB RAM, 12 logical CPUs, Docker Desktop 29.8.2 with 7.4 GiB and 12 CPUs, the step 1 stack and telemetry-sim running idle alongside, about 0.9 GiB). 120 s per case, shop-api pods limited to 1 CPU / 1 GiB, pool of 10 per pod.

| Case | Replicas | Target req/s (checkout) | Achieved | Dropped | Failed | Checkout p95 | shop-api per pod, peak | Postgres, peak | k6, peak | kind node CPU (of 1200%) | All Docker containers, peak mem |
|---|---|---|---|---|---|---|---|---|---|---|---|
| ×1 | 2 | 400 (20) | 400 (20) | 0 | 0% | 297 ms | 13% of a core, 42 MiB | 23%, 99 MiB | 45%, 73 MiB | 121% | 2.2 GiB |
| ×5 | 4 | 2,000 (100) | 2,000 (100) | 0 | 0% | 299 ms | 27%, 33 MiB | 96%, 166 MiB | 147%, 116 MiB | 536% | 2.4 GiB |
| ×5 with OpenTelemetry SDK | 4 | 2,000 (100) | 1,999 (100) | 138 of 240,000 | 0% | 299 ms | 33%, 72 MiB | 91%, 138 MiB | 138%, 142 MiB | 472% | 2.6 GiB |
| ×5, half the browsing | 4 | 1,000 (100) | 1,000 (100) | 0 | 0% | 297 ms | 18%, 57 MiB | 58%, 120 MiB | 90%, 97 MiB | 264% | 2.4 GiB |
| ×5, checkout and a little browsing | 4 | 500 (100) | 500 (100) | 0 | 0% | 297 ms | 16%, 58 MiB | 72%, 124 MiB | 70%, 84 MiB | 256% | 2.4 GiB |

"×5 with OpenTelemetry SDK" runs the HTTP, `pg` and runtime instrumentation with 1% head sampling and OTLP export every 10 s to a collector (contrib 0.165.0) in `lab-system` that discards the data (the collector used 1% CPU and 46 MiB). Browse routes answer in 2–3 ms p95; checkout is dominated by the stand-in payment time.

**Gate: passed.** Machine A sustains checkout at 100 req/s at ×5, and the full 2,000 req/s mix, with headroom: about 5 of 12 cores are busy in total (k6 about 1.4 of them, Postgres about 1). **Not measured by this spike, and still to be checked from item 3 on:** the real shop-api's pino logging, the logs bridge, manual spans and metrics, the Postgres and kubelet receivers and the log pipeline, a growing leak, and the observability stack under real ingest. Expect more CPU than the table shows; `real:smoke` and the live checks will say.

**Machine B still has to run `npm run real:spike`** (it fetches kind itself; the first run pulls images and takes several minutes) and add its row here. If `x5` fails there, the fallback is `x5-half`.

## Where the build differs

Found while building; the sections above were corrected where they were wrong, and this list records the rest.

- **Images are pulled by the cluster, not loaded.** `kind load docker-image` fails for multi-platform images with Docker's containerd image store (`content digest … not found`). Only images we build ourselves (single platform) are loaded; third-party images (Postgres, k6, collector, Redis, PgBouncer) are pulled by the node.
- **Postgres readiness.** `pg_isready` without a host answers on the Unix socket while the image's init script still runs a temporary server that then shuts down, so the probe must use `-h 127.0.0.1`.
- **OpenTelemetry package pins.** `@opentelemetry/sdk-node` 0.301.2 needs the API at 1.10 and brings `sdk-trace` / `sdk-metrics` 3.1.1 (the old `sdk-trace-base` name conflicts with it). The instrumentation names to check in item 3 are those of these versions.

### Item 2 (cluster and telemetry plumbing)

- **The cluster is `prod`** (node `prod-control-plane`, so events never say "kind" or "lab") and is created **on the Compose network `lab-net`** (`KIND_EXPERIMENTAL_DOCKER_NETWORK`), so pods reach the stack's collector as `otel-collector:4318` with no host networking. `real:up` therefore needs `obs:up` first.
- **The `k8s_cluster`, `kubeletstats` and `k8sobjects` receivers (contrib 0.165.0) emit the catalogue's names unchanged**: `container.memory.working_set`, `container.cpu.usage`, `k8s.container.memory_limit`, `k8s.container.restarts`, `k8s.deployment.desired`, `k8s.deployment.available`, with the catalogue's units. The agent maps `service.name` = container name, `service.instance.id` = pod name (`shop-api-deployment` for deployment-level series) and takes `service.version` from the pod label `version` (a display version, as in the generator's `k8s.pod.label.version`). The only gap: deployment-level series have no `service_version` (the receiver doesn't know a deployment's current image version).
- **There is no Kubernetes event called OOMKilled.** The kubelet records an out-of-memory kill only in the pod's status (`lastState.terminated.reason`), and the kernel's `OOMKilling` node event was not produced on kind. The agent therefore watches pods and turns the status change into the catalogue's `OOMKilled` line (`Container shop-api was OOMKilled (exit code 137), memory limit 128Mi`) stamped with the kill's own time. Every update of the pod makes the same line (same time, body and labels), which Loki stores once. The player dashboards' annotation (`OOMKilled|BackOff`) works unchanged. `BackOff` is a real event.
- **Real event texts differ from the generator's.** Kubernetes 1.36 says `Container created`, `Container started` and `Container image "…" already present on machine and can be accessed by the pod`, not `Created container shop-api` and so on. The generator and the catalogue examples get the real texts once item 3 has produced every event of the incident 1 slice (one pass, one commit).
- **`lab.run_id` is an environment variable of the agent Deployment**, not a hot-reloaded config: the operator will set it and the agent restarts (about 10 s without cluster metrics; the shop's SDK retries its export meanwhile). `real:up` re-applies the agent's manifest, which sets the run id back to `none`: start a new run after a `real:up`.
- **Nothing of the collector's identity reaches the stack**: the instrumentation scope is rewritten to `shop` (as the generator emits), receiver bookkeeping (`event.name`, `event.domain`, `k8s.resource.name`, observed time) is removed, the agent's own telemetry is off, and the `lab-system` namespace, the node and non-shop pods are filtered out. A scan of every Prometheus label value and Loki index label of the run finds none of: lab-system, otel-agent, otelcol, kind, control-plane, operator.

### Item 3 (shop-api, Postgres, mock provider, k6, operator: the incident 1 slice)

What is built: four shop-api images from one code base (`server/real/shop-api`), the schema and seed (`server/real/db`), the mock provider (`server/real/payments-mock`), a k6 deployment (`server/real/loadgen`), `lab-operator` (`server/real/operator`) and `npm run real:smoke`, which plays the start of incident 1 and checks it live.

- **The shop's telemetry is wired by hand, not by auto-instrumentation.** The HTTP instrumentation has no route template (`http.route` would be missing on a plain `http` server) and the `pg` instrumentation names spans `pg.query:SELECT shop`, not `SELECT reservations`, so the catalogue could not be met with it. One module (`telemetry.mjs`) sets up the SDK (metrics, traces, logs over OTLP) and `main.mjs` records the catalogue's instruments itself, from real values: runtime metrics come from `v8.getHeapStatistics()`, `monitorEventLoopDelay` and a `PerformanceObserver` on GC; the pool metrics from `pg.Pool`'s counters and a timed `connect()`; statement durations from timing each `query()`.
- **Pins:** `@opentelemetry/api` 1.10.0, `api-logs` 0.223.0, `sdk-metrics`, `sdk-trace`, `sdk-logs`, `resources`, `context-async-hooks` 3.1.1, exporters and `otlp-transformer` 0.301.2, `pg` 8.23.1. The 3.x SDK renamed `sdk-trace-base` to `sdk-trace` (`TracerProvider`) and takes an options object in `BatchLogRecordProcessor`.
- **Exemplars are attached by the app.** The JS metrics SDK has no exemplar support. The app remembers, per histogram series, the latest observation that belongs to a sampled trace, and its exporter (OTLP JSON, through `otlp-transformer`) puts it on the matching data point. The trace is always exported, so every exemplar resolves, as the catalogue requires.
- **Trace sampling is in the app:** ordinary requests are sampled at 1%, and a failed request's trace is always kept, up to 6 per error type per 10 s (the agent cannot do this: it never sees a trace before the app exports it). Spans of one millisecond often carry the same start time, so span order in a trace is only reliable between spans that are further apart; `real:smoke` checks for the presence of the catalogue's spans, not for their order.
- **The leak is real.** The `new-leaky` image keeps a debug record (about 6.6 KB: a 6,500-character string and a small object; the size was calibrated) of every handled request in a module-level array. Node's old-space limit is derived from the container's memory limit at start (`--max-old-space-size` = limit minus 40 MiB, from `/sys/fs/cgroup/memory.max`), so `v8js.memory.heap.limit` follows the limit players see. The pod is killed by the kernel when its memory reaches the container limit, before V8 reaches its own limit: real `OOMKilled`, exit code 137. Measured with traffic spread evenly over two pods: first OOMKilled 5.0 minutes after the deploy at 512 MiB and ×1 in the last `real:smoke` (target 4–6 min; at 5.6 KB per request it was 6.3–6.5 min), heap peak 406 MiB of a 475 MiB limit, GC share of wall time about 2%. Real runs vary by about ±0.7 min with how traffic splits during the rollout.
- **Connections are closed after 50 requests** (the app sets `Connection: close` on the 50th response of a socket, like a web server's `keepalive_requests`). With kept-alive connections kube-proxy pins each connection to a pod, and one of two pods received 80% of the traffic (it died after 3.6 minutes while the other leaked slowly); a load balancer spreads requests, and the generator does too. Node's `server.maxRequestsPerSocket` is not the same: it answers the requests after the limit with 503 instead of closing the socket (traffic dropped to zero). Opening a new connection per request in k6 spread the load but cost k6 two cores and caused dial timeouts, so it was dropped.
- **Postgres limits and seed.** The pod has a 4-core limit (the `standard` size; the operator will raise it for `large` in item 4) and `max_parallel_workers_per_gather=0`; with parallel scans the same query used twice the CPU. The seed has 250,000 reservations: a sequential scan costs about 15 ms of CPU on an idle database, so availability on the new release uses about 1.5 cores at ×1 (380,000 rows used about 5 cores and starved k6). The seed size is recorded in a database comment, and the operator rebuilds the template when it changes.
- **The payment providers live in `lab-system`**, not in `wintergear` as the diagram shows: they are external to the shop, and in `lab-system` nothing about them (pods, events, logs) can reach the stack. The CoreDNS rewrite maps `payments-primary.example` / `payments-secondary.example` to their services there.
- **Postgres** runs as StatefulSet `postgres` (pod `postgres-0`) with `max_connections=60` (the starting state's value). The `shop` database is created for each run from the template `shop_seed` (250,000 reservations, 5,000 inventory rows, no index on `reservations(sku, status)`; a sequential scan answers availability in about 20–40 ms under load; see the next bullet for the size). Postgres telemetry (receivers, `sqlquery`, log-derived counters) is item 4: until then the Postgres dashboard shows only container CPU and memory, and `postgres` has no logs in Loki.
- **The operator keeps its state in memory.** `POST /run` answers at once and runs the run in the background: stop the old run's traffic and pods (their events belong to the old run), set the new run id on the agent (rolls it, about 15 s), recreate the database, deploy the previous release at the baseline, warm up (`warmupMinutes`, default 10, from `WARMUP_MINUTES`), then roll out the starting state and set the scenario. `GET /state` reports `phase` (`resetting`, `warming`, `running`, `failed`) and `settled` is true only in `running` with every deployment rolled out. A restart of the operator (a `real:up` that rebuilt its image) ends the run's bookkeeping, not its traffic: start a new run. `PUT /state` returns 409 until the run is `running`, and 501 for a state that changes a field the operator cannot apply yet. Implemented so far: `release`, `memoryLeak`, `replicas`, `memoryMiB`, `poolPerReplica`, `sqlTimeoutSec`, `paymentProvider`.
- **k6 cannot change its arrival rate inside a running test**, so a scenario change restarts the k6 pod (a few seconds without traffic). The plan allowed for this.
- **`shop-api` and `k6` are create-only manifests** (`# create-only` first line): the operator owns their replicas, image, memory and rate once they exist, and `kubectl apply` would reset those fields. `real:up --reset` recreates them.
- **Event texts and the node name.** Real Kubernetes 1.36 texts replaced the generator's older ones (`Scaled up replica set X from 1 to 2`, `Container created`, `Container started`, `Container image "…" already present on machine and can be accessed by the pod`, `Stopping container shop-api`); the generator and the catalogue examples were changed to match (shared contract: tell the other person). Real clusters also emit `SuccessfulDelete` and `Unhealthy` (a failed readiness probe while a pod starts), which the generator does not. The agent replaces the kind node's name with `node-1` in event texts.
- **`shop.payment.reconciliation.pending`** (the `shop-api-deployment` instance) and the Postgres, PgBouncer and Redis series belong to items 4 and 5.
- **Not measured yet:** CPU of the whole real stack with the final instrumentation under ×5 (the spike had a minimal API); the next items measure it.

- **Result:** `npm run real:smoke` passes all 20 checks (about 11 minutes): catalogue metrics and labels, the traffic mix (368 req/s at ×1 measured, the target is about 400), exemplars that resolve, request logs and traces in Tempo, the real OOMKilled at 5.0 minutes with the catalogue's line, the restart counter, the rollback through `PUT /state` (both pods on 2026.11.3, `settled`, heap flat at 22 MiB) and the live giveaway scan.
- **Traffic** measured 371–396 req/s at ×1 in the last runs (target 400, tolerance 360–440 in `real:smoke`): k6 shares the machine with everything else. Item 7's calibration will look at the remaining shortfall.
- **Kubernetes events carry the time Kubernetes gave them** (`lastTimestamp`, `firstTimestamp` or `eventTime`), and events older than 90 s at ingestion are dropped. Without this, every restart of the agent (each new run restarts it) replays the watch's history stamped "now" and under the new run id, which put the previous run's events into the next run. The kernel's `OOMKilling` node event is not produced on kind, so the OOM line is derived from the pod status (item 2).
### Item 4 (the mechanisms behind incidents 2 and 3)

What is built, and verified live by `npm run real:smoke:mech` (15 checks, about 10 minutes, at ×1) and `npm run real:smoke:x5` (4 checks, about 6 minutes, incident 2 at ×5): the index build, the Postgres restart for `max_connections` and the database size, PgBouncer, the slow-provider convoy, the payment guard with the short transaction, and the Postgres, PgBouncer and reconciliation telemetry. **Not done yet:** the live evidence checks for incidents 2 and 3 against the tree's descriptions (item 7), and calibration of the numbers (item 7).

- **`indexPresent`** is `CREATE INDEX CONCURRENTLY reservations_sku_status_idx` / `DROP INDEX CONCURRENTLY`, run by the operator in the background; `settled` is false until it ends. On this seed (250,000 rows) the build takes only a few seconds, not the generator's 60–110 s, so the build-progress gauge (`postgresql.index.build.progress`, read from `pg_stat_progress_create_index`) is visible for a moment only. Result: sequential scans 100/s to 0, availability statement p95 25 ms to 2 ms.
- **`postgresMaxConnections` and `dbSize`** are real settings. `max_connections` is `ALTER SYSTEM` plus a restart of `postgres-0` (the pod is deleted, the StatefulSet recreates it); `dbSize` patches the StatefulSet's CPU and memory limits (`standard` 4 cores / 1 GiB, `large` 8 cores / 2 GiB), which rolls the pod. Both together restart it once. The restart is a real outage for the shop (pool errors until it is back); `postgresql.connection.max` and the logs (`database system is ready to accept connections`) show it. The Postgres manifest no longer passes `max_connections` on the command line (that would override `ALTER SYSTEM`); the operator sets it at the start of every run, which restarts Postgres once on a fresh cluster.
- **`sqlTimeoutSec`** is also set as `ALTER DATABASE shop SET statement_timeout` (new connections), next to the app's own `SET` on connect, because a `SET` does not survive transaction pooling.
- **PgBouncer** is StatefulSet `pgbouncer` (pod `pgbouncer-0`, 0 or 1 replicas, config in a ConfigMap, transaction pooling, `default_pool_size` 24, `query_wait_timeout` 2 s). Starting it scales the StatefulSet, waits for ready, then points shop-api at it through the ConfigMap; stopping it points shop-api back first, waits for the mounted file to reach the pods, then removes it. shop-api builds a new pool when the database host changes and drains the old one. Result at ×1: Postgres backends 23–25 with 9 active clients and 5–8 server connections (before: 40 pool connections).
- **Payment paths.** `paymentFlow` `inside-transaction` holds the inventory row's transaction and a pooled connection open while the provider answers; `short-transaction` reserves and commits, pays with no connection held, then confirms (and releases the reservation if the payment fails). `paymentGuard` `timeout+breaker` is a 2 s timeout, one retry, and a circuit breaker per provider (5 failures in 10 s opens it for 10 s, then one probe; `shop.payment.circuit_breaker.state`, log lines for each change, `circuit_open` errors and a `circuit_open` span event). `paymentIdempotency` sends the checkout id as `Idempotency-Key`; the mock provider returns the first answer for a repeated key. All three are ConfigMap flags read by the app within about a minute.
- **The real incident 3 appears by itself** when the primary provider is slow (4–6 s) at the starting state: 20–40 sessions `idle in transaction`, pool timeouts, statement timeouts, checkout p95 5–8 s. With the guard and short transactions the breaker opens and the sessions go to 0 within minutes.
- **`shop.payment.reconciliation.pending`** is a gauge of the `shop-api-deployment` instance, computed by the operator every 10 s: each charge in the providers' ledgers (the mock provider records every charge by checkout id, a retry without a key charges again) without a paid order in the database, plus every extra charge of one checkout. The operator pushes it to the agent over OTLP like any metric of the shop; it carries no mark of its origin. The `orders` table has a `checkout_id` column for this (the seed template was rebuilt).
- **Postgres telemetry** (agent, `postgresql` receiver 0.165.0 plus `sql_query` plus log files): `postgresql.backends`, `connection.max`, `commits`, `rollbacks`, `operations`, `index.scans`, `sequential_scans` come from the receiver with the catalogue's names and units; `database`, `table` and `index` move from resource to data point attributes (`db.namespace`, `db.collection.name`, `postgresql.index.name`), and the feature gate `receiver.postgresql.separateSchemaAttr` removes the `public.` prefix. From SQL on the statistics views: `activity.count` (always one row per state, so the gauge falls to 0; Prometheus keeps the last pushed value for 5 minutes otherwise), `lock.waits` (always a row; waits on rows are attributed to `inventory`), `rows.scanned`, `index.build.progress`. `system.cpu.utilization` is the container's CPU as a share of its limit (`k8s.container.cpu_limit_utilization`, renamed for the postgres container only). The receiver's other metrics are dropped.
- **Postgres logs** come from the container's log file (`filelog` with the CRI parser; the agent runs as root and mounts `/var/log/pods` read-only), with `log_line_prefix` empty so the line starts at `LOG:`, `log_min_duration_statement=100`, and multi-line entries (statement, `DETAIL:`) joined. `postgresql.connection.rejected` and `postgresql.statement.timeouts` are `count` connector metrics on those log lines (a refusal with `max_connections` 30 gave 173 refusals in the log and `postgresql_connection_rejected_total` 173; statement timeouts are counted in every convoy run); `postgresql.lock.wait_time` is a histogram made by the `signaltometrics` connector from the `acquired … after N ms` lines (`log_lock_waits`, `deadlock_timeout` 1 s), so only waits over one second are recorded. **Not done:** `auto_explain` plans.
- **×5 works on this machine.** `real:smoke:x5`: the safe release at ×5 with no index saturates the 4-core database (99% of its limit), availability p95 2.8 s, pool timeouts, and checkout still runs at 80–100 req/s; after the index build the shop serves 1,999 req/s, database CPU 13%, availability p95 0.13 s. The whole Docker VM uses about 2.4 GiB and the kind node about 6 cores at that load.
- **PgBouncer telemetry:** `pgbouncer.clients` and `pgbouncer.servers` by state, from `SHOW POOLS` on the admin console through `sql_query` (works with PgBouncer's console; the receiver emits one row per pool, so the `pgbouncer` admin pool is dropped); logs through `filelog` with PgBouncer's own timestamp prefix stripped. The agent logs a scrape error every 10 s while PgBouncer is off.

### Item 5 (cache, limiter, client behaviour, restart schedule)

Verified live by `npm run real:smoke:controls` (about 15 minutes, ×1 traffic). **Not done yet:** calibration of the numbers against the generator's (item 7), and the incident-level evidence checks.

- **`cache`** is a StatefulSet `redis` (pod `redis-0`, 0 or 1 replicas, no persistence, `maxmemory` 128 MB), started and stopped by the operator like PgBouncer. shop-api uses it for product listings (key group `catalog`) and availability (key group `availability`, one key per SKU) when its configuration says `cache: naive-5min`: cache-aside, `GET`, then on a miss the normal path and a `SET`. **Every key expires at the next five-minute mark of the wall clock** (`PXAT`), so keys written at different times still expire together. A new pod is a cold cache. If Redis is away a lookup is a miss (no offline queue, no errors for the customer). Telemetry: `shop.cache.requests` (`cache.result`, `cache.key_group`), a `GET` client span with `db.system.name=redis`, and from the agent's `redis` receiver `redis.keyspace.hits/misses`, `commands.processed`, `commands`, `keys.expired`, `db.keys`, `clients.connected`, `memory.used` (catalogue names, `service.name=redis`, instance `redis-0`) and the container's log (`Ready to accept connections tcp`). Measured at ×1: hit ratio about 94%; at the mark about 4,800 keys expire at once and refill within a minute.
- **`admissionRps`** is a token bucket on `POST /api/checkout` in each pod, rate = limit divided by the replica count (the operator writes `replicas` into the configuration, so a scale changes each pod's share). A rejected request is a 429 with `Retry-After`, `error.type=429`, answered before it takes a connection. At a limit of 10/s and 20 checkouts/s the admitted rate was about 12/s (the bucket holds one second of burst). 429 request logs are limited to 5 a second per pod.
- **`clientBackoff`** is the k6 script's retry behaviour: a request that fails (no answer, 5xx, 429) is tried up to three more times, at once (default) or after 0.5, 1 and 2 s with ±50% jitter. k6 reads the setting from `GET /client-config` on the operator every 5 s. Every attempt carries `x-retry-count` (the `http.request.resend_count` of the logs), and every attempt of one checkout carries the same `x-checkout-id`, so a retry is a duplicate charge unless `paymentIdempotency` is on (which feeds the reconciliation gauge). **Retries are on for all traffic from this item on**, so incident 3's convoy now includes them.
- **`sqlTimeoutSec`** was already real (item 3: `ALTER DATABASE … statement_timeout` plus the app's `SET`); the controls test checks the value is on the database after a change, and item 4's convoy check counts the cancelled statements.
- **`restartEveryMin`** is a CronJob `shop-api-restart` in `wintergear` that the operator creates and deletes (`timeZone: Etc/UTC`). An init container runs `kubectl rollout restart deployment/shop-api` (image `registry.k8s.io/kubectl`, pinned as `KUBECTL_IMAGE`), then a second container creates an Event on the Deployment with the catalogue's text `Rolling restart triggered by CronJob shop-api-restart`. The `Created job shop-api-restart-…` event comes from Kubernetes itself. A restart is a real rolling update; pods are replaced one at a time and a pod stopped mid-request drops it.

### Where item 5 differs from the plan or the generator
- **Cron cannot express every interval.** The schedule is a cron expression: an interval that divides the hour (1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30 min) or a whole number of hours that divides the day. Other values are rounded to the nearest one (the transition says so). The first run is within one interval of the change, as in the generator. Only 5 is used by an action.
- **Event timestamps.** The event created by the job has no timestamps, so the agent now takes its time from `metadata.creationTimestamp` when the event has none.
- **Job pods are named `shop-api-restart-…`**, so the agent's pod filter now matches the exact names of the shop's pods (before, the prefix `shop-api-` would have let the job pods' container metrics through as `shop-api` series).
- **The cache stampede is mild.** Keys are refilled on demand, not all at once, so the miss ratio peaks around 17% (steady about 5%), not the generator's 65% during the burst. Calibration (item 7) decides whether to change the key population or the generator's numbers.
- **Real Redis does not log expiries.** The catalogue's `12000 keys expired in the active expire cycle …` line is the generator's invention; the real Redis log has only start-up and warning lines. Open for the item 7 parity report (it is a shared-contract text, so the other person must be told before it changes).
- **The back-off check is weak.** The test shows that the setting reaches the clients and retries arrive with and without it; it does not yet show the difference between the two in load on the shop (item 7).


### Item 6 (backend switch and contract)

- **`docs/backend-api.md`** writes the control API down: endpoints, status codes, the shared `GET /state` shape, what `settled` means, and what the backends may differ in. **`test/backend/contract.test.ts`** sends the same requests to both backends (the generator is started by the test on a free port; the real one is given with `BACKEND_REAL_URL`, `npm run test:backend:real`) and checks status codes, bodies, the shared validation wording and the `settled` behaviour. `npm test` runs the generator half.
- **Switching** is one setting: the controller's `SIM_URL`, which Compose fills from `BACKEND_URL` (default the generator). `lab:up -- --backend real` runs `real:up`, stops the generator, and starts the controller with `BACKEND_URL=http://prod-control-plane:30410` (the kind node is on the Compose network and publishes the operator on its node port). `lab:up` the other way stops the cluster's traffic through `POST /stop`. The controller, lab UI, game logic and dashboards were not touched.

### Where item 6 differs from the plan or the generator
- **The operator was brought in line with the generator** where the comparison showed a difference: `POST /stop` no longer forgets the run (`GET /state` stays readable with `running: false`, `GET /health` reports `status: "stopped"` until the next run; HTTP 200, not the generator's 503, so a stopped operator can still take the next run and `lab:up` finds it), and the `501 cannot change … yet` answer is gone (all 18 fields are real). The contract test also found that `settled` was `true` at once after a configuration-only change; it now stays `false` for 90 s, the time a mounted ConfigMap needs to reach the pods (the real incident actions that change configuration therefore wait that long, as the generator's `config-rollout` does).
- **Fixed (see below): a game on the real backend started before the incident existed.** `POST /game/start` returns as soon as `POST /run` does, and the controller opens the first diagnosis at once. On the generator that is right (history is backfilled and the incident is already visible). On the real backend the run resets, then warms up for ten minutes on the previous release, and only then rolls out the starting state, so for those minutes the shop is healthy, and a `PUT /state` (an action taken early) is answered 409 and becomes the controller's 502. Checked live: after `lab:up -- --backend real` and `POST /game/start`, the controller showed phase `diagnosing` while the operator was `warming`. The fix, made right after item 6: the controller has a `preparing` phase (`Game.start` reads the optional `phase`, `warmupEndsAt` and `error` of `GET /state`; a backend without `phase`, the generator, is ready at once and nothing changes for it), the lab shows a waiting screen with a countdown (`PreparingScreen`, header label "Getting ready"), and diagnoses and actions are refused with 409 meanwhile. It touched game code (`server/controller/game.ts`, `sim-client.ts`, `src/sim/api-types.ts`, `src/App.tsx`, `src/components/Header.tsx`, `useGame.ts`); the other person should know.
- **Not covered by the contract test:** timing and telemetry (item 7), and the real backend's `phase`/`warmupMinutes`, which the document lists as real-only.
- **`/health` after a stop:** the generator answers 503 (also before its first run, only seen with `SIM_AUTOSTART=0`, which Compose never sets); the operator answers 200 with `status: "stopped"`. The document says so and the contract test accepts both.

## Risks

- **The laptop can't carry the load.** The spike comes first, with a stop-and-decide gate.
- **Real behaviour differs from the generator** (OOM timing, seq-scan cost, lock convoy shape). Expected: that's what the parity report is for. Calibrate the real system first, then the generator.
- **Instrumentation names drift from the catalogue** (auto-instrumentation versions rename attributes). Pin the SDK and instrumentation versions; the live evidence suite and `real:smoke` query by catalogue name and fail on drift.
- **Giveaways from the platform**: image tags, pod labels, events, Postgres object names, log lines from libraries. The live giveaway scan runs on every `real:smoke`.
- **Real runs are slow and not deterministic.** Evidence checks use directions and ranges, as in step 2; the generator stays the backend for fast tests.
- **Windows specifics**: kind on Docker Desktop with WSL2, line endings in manifests (`.gitattributes` already forces LF), and long image builds. Scripts are Node, as everywhere else.
- **Docker Desktop resources shared with the step 1 stack.** The stack's memory caps stay; the cluster gets its own budget from the spike.

## Out of scope for step 5

Changes to the game logic, tree, scoring, lab UI or player dashboards (beyond fixes the real system proves necessary), deployment beyond localhost, cloud Kubernetes, multiple concurrent players, alerting, and production hardening of the mock services.
