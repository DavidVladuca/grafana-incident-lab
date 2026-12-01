# Telemetry conventions

The contract between **producers** (step 2 synthetic generator, step 5 real services) and **consumers** (dashboards, the game). Shared document: tell the other person before changing it. Config that must stay in sync with this file: `server/observability/prometheus/prometheus.yml` (`otlp.promote_resource_attributes`) and `server/observability/loki/config.yaml` (`limits_config.otlp_config`). `npm run obs:smoke` fails if they drift.

Everything is sent as OTLP to the collector (`localhost:4317` gRPC, `localhost:4318` HTTP; `otel-collector:4317` inside `lab-net`). The collector does not rewrite attributes, so producers must follow this document.

## Resource attributes (on every signal)

| Attribute | Example | Prometheus label | Loki index label | Notes |
|---|---|---|---|---|
| `service.name` | `shop-api` | `job` (see below) | `service_name` | The simulated service (`shop-api`, `postgres`, …), never the name of the generator |
| `service.namespace` | `wintergear` | `service_namespace` | `service_namespace` | |
| `service.version` | `2026.11.2` | `service_version` | no (structured metadata) | **Player-facing version string.** Internal release IDs (`new-leaky`, `legacy`) must never appear in telemetry |
| `service.instance.id` | `shop-api-6d8f9c7b4-x2k9p` | `instance` | no (structured metadata) | Replica |
| `deployment.environment.name` | `production` | `deployment_environment_name` | `deployment_environment_name` | Fiction: the player is on call for prod |
| `cloud.region` | `eu-west-1` | `cloud_region` | `cloud_region` | **The only region in the story.** Keep the attribute so multi-region stays possible |
| `lab.run_id` | `r-20261123-171233` | `lab_run_id` | no (structured metadata) | Isolates one run; hide from player dashboards |
| `lab.source` | `smoke` | no (only in `target_info`) | no (structured metadata) | Debugging only. **Not set by the step 2 generator or by real services**: a value like `synthetic` would give the game away (see *Changes to the conventions made in step 2*) |

**`job` is `<service.namespace>/<service.name>`.** Prometheus builds it that way when a namespace is set, so dashboards filter on `job="wintergear/shop-api"`, not `job="shop-api"`. Verified on Prometheus v3.16 (`obs:smoke` checks it).

Loki index labels are exactly `service_name`, `service_namespace`, `deployment_environment_name`, `cloud_region`. Everything else, including `trace_id`, `span_id`, `service.version`, `service.instance.id` and `lab.run_id`, is structured metadata: query it with a pipeline filter, e.g. `{service_name="shop-api"} | trace_id="<id>"` or `| lab_run_id="r-20261123-171233"`. Dots in names become underscores.

## Release display names

Players see version strings, never internal release IDs. The mapping lives in `server/sim/releases.ts` (and, in step 3, the controller); it is not part of telemetry. A version is a plain `service.version` value: it can only be told apart by its number.

| Internal release ID | `service.version` shown to players |
|---|---|
| `legacy` | `2026.10.4` |
| `legacy-patched` | `2026.10.5` |
| `new-leaky` | `2026.11.2` |
| `new-safe` | `2026.11.3` |

## Metric naming

Metric names follow OpenTelemetry semantic conventions. Prometheus rewrites them on ingestion (translation strategy `UnderscoreEscapingWithSuffixes`): dots become underscores, a unit suffix is added, counters get `_total`, histograms become `_bucket` / `_sum` / `_count`.

| OTel name | Instrument, unit | Prometheus name |
|---|---|---|
| `http.server.request.duration` | histogram, `s` | `http_server_request_duration_seconds_bucket` / `_sum` / `_count` |
| any counter, e.g. `checkout.orders.placed` | counter, `{order}` | `checkout_orders_placed_total` (curly-brace units add no unit suffix) |
| `db.client.connection.count` | updowncounter, `{connection}` | `db_client_connection_count` |
| `v8js.memory.heap.used` | gauge, `By` | `v8js_memory_heap_used_bytes` |
| any gauge with unit `1` | gauge, `1` | `<name>_ratio` |

Verified in this stack: a gauge with unit `{check}` arrives unsuffixed, and Tempo's generator adds `traces_spanmetrics_*` and `traces_service_graph_*`. The other rows follow the documented translation rules; check each new metric once with `obs:smoke`-style queries when step 2 adds it.

## Rules

- Units are always set (`s`, `By`, `{request}`), never baked into names.
- High-cardinality values (user IDs, order IDs, SKUs, trace IDs) go in span attributes or log structured metadata, never in metric labels or Loki index labels.
- Every log record emitted during a request carries `trace_id` and `span_id`.
- Latency metrics are histograms, not averages, so p95/p99 and exemplars work.
- Anything that would give away the answer (internal release IDs, "leak", "defect", fault flags) never appears in any signal.
- Backdated or slightly late data is accepted up to 30 minutes in Prometheus; Loki accepts out-of-order logs. Anything older is dropped.

## Fixed data source UIDs

Dashboards reference these forever: `prometheus`, `loki`, `tempo`.

## Catalogue (step 2)

What `shop-api`, `postgres`, `pgbouncer`, `redis` and `k8s-events` emit. The step 2 generator implements it; the step 5 real services must emit the same names and labels, so dashboards never change. Prometheus names follow the translation rules above (verified on the running stack). "When" says which state makes a series exist, so a dashboard can tell "zero" from "not there".

### Topology of the story

| `service.name` | `service.instance.id` | Present when |
|---|---|---|
| `shop-api` | one pod per replica, `shop-api-<replicaset-hash>-<5 chars>`; plus `shop-api-deployment` for deployment-level metrics | always |
| `postgres` | `postgres-0` | always |
| `pgbouncer` | `pgbouncer-0` | PgBouncer is on |
| `redis` | `redis-0` | the cache is on |
| `k8s-events` | `event-exporter-0` | always (log stream only) |

The payment providers are external and emit nothing. They are visible only through `shop-api`'s client spans and metrics, with `server.address` = `payments-primary.example` or `payments-secondary.example`.

`shop-api` resources also carry `k8s.namespace.name=wintergear`, `k8s.deployment.name=shop-api`, `k8s.pod.name` (= `service.instance.id`) and `k8s.container.name=shop-api`. These are not promoted to labels. A container that restarts inside its pod (an out-of-memory kill) keeps `service.instance.id`, and its counters reset to zero with a new start time.

Routes (`http.route`): `/api/products`, `/api/products/{id}/availability`, `/api/cart`, `/api/checkout`.

### Metrics: shop-api (per pod)

| OTel name | Type, unit | Attributes | Prometheus name | When |
|---|---|---|---|---|
| `http.server.request.duration` | histogram, `s`, exemplars | `http.request.method`, `http.route`, `http.response.status_code`, `error.type` (5xx and 429 only) | `http_server_request_duration_seconds_{bucket,sum,count}` | always |
| `http.server.active_requests` | updowncounter, `{request}` | `http.route` | `http_server_active_requests` | always |
| `v8js.memory.heap.used`, `v8js.memory.heap.limit` | gauge, `By` | none | `v8js_memory_heap_used_bytes`, `v8js_memory_heap_limit_bytes` | always |
| `v8js.gc.duration` | histogram, `s` | `v8js.gc.type` (`minor`, `major`) | `v8js_gc_duration_seconds_*` | always |
| `nodejs.eventloop.delay.p99` | gauge, `s` | none | `nodejs_eventloop_delay_p99_seconds` | always |
| `db.client.connection.count` | updowncounter, `{connection}` | `db.client.connection.pool.name` (`main`), `db.client.connection.state` (`used`, `idle`) | `db_client_connection_count` | always |
| `db.client.connection.max` | updowncounter, `{connection}` | pool name | `db_client_connection_max` | always |
| `db.client.connection.pending_requests` | updowncounter, `{request}` | pool name | `db_client_connection_pending_requests` | always |
| `db.client.connection.wait_time` | histogram, `s` | pool name | `db_client_connection_wait_time_seconds_*` | always |
| `db.client.connection.timeouts` | counter, `{timeout}` | pool name | `db_client_connection_timeouts_total` | after the first acquire timeout |
| `db.client.operation.duration` | histogram, `s` | `db.system.name`, `db.operation.name`, `db.collection.name`, `error.type` | `db_client_operation_duration_seconds_*` | always |
| `shop.db.queries_per_request` | histogram, `{query}` | `http.route` | `shop_db_queries_per_request_*` | always |
| `http.client.request.duration` | histogram, `s` | `http.request.method`, `server.address`, `http.response.status_code`, `error.type` | `http_client_request_duration_seconds_*` | payment calls |
| `shop.payment.attempts` | counter, `{attempt}` | `outcome` (`authorized`, `declined`, `failed`, `timeout`, `unknown`), `server.address` | `shop_payment_attempts_total` | payment calls |
| `shop.payment.circuit_breaker.state` | gauge, `{state}` (0 closed, 1 half-open, 2 open) | `server.address` | `shop_payment_circuit_breaker_state` | `paymentGuard = timeout+breaker` |
| `shop.orders.placed` | counter, `{order}` | none | `shop_orders_placed_total` | always |
| `shop.cache.requests` | counter, `{request}` | `cache.result` (`hit`, `miss`), `cache.key_group` | `shop_cache_requests_total` | the cache is on |
| `container.memory.working_set`, `k8s.container.memory_limit` | gauge, `By` | none | `container_memory_working_set_bytes`, `k8s_container_memory_limit_bytes` | always |
| `container.cpu.usage` | gauge, `{cpu}` | none | `container_cpu_usage` | always |
| `k8s.container.restarts` | updowncounter, `{restart}` | none | `k8s_container_restarts` | always |

From the `shop-api-deployment` instance: `k8s.deployment.desired` and `k8s.deployment.available` (updowncounter, `{pod}`, attribute `k8s.deployment.name`; Prometheus `k8s_deployment_desired`, `k8s_deployment_available`) and `shop.payment.reconciliation.pending` (gauge, `{payment}`; `shop_payment_reconciliation_pending`): payments needing manual reconciliation, such as double charges or a charge without an order.

Histogram bucket bounds: HTTP durations `5 ms … 15 s` with extra resolution between 100 ms and 1 s and around 4–6 s; database operations `0.5 ms … 10 s`.

### Metrics: postgres, pgbouncer, redis

Names, units and attribute names come from the OpenTelemetry Collector contrib receivers (checked 2026-11-23) wherever the receiver has the metric. There is no pgbouncer receiver, so those names are ours. Database attributes are `db.namespace` (`shop`) and `db.collection.name` (the table).

| Service | OTel name | Type, unit | Attributes | Prometheus name | When |
|---|---|---|---|---|---|
| postgres | `postgresql.backends` | updowncounter, `1` | `db.namespace` | `postgresql_backends` | always |
| postgres | `postgresql.connection.max` | gauge, `{connections}` | none | `postgresql_connection_max` | always |
| postgres | `postgresql.activity.count` | gauge, `{connection}` | `postgresql.state` (`active`, `idle`, `idle_in_transaction`) | `postgresql_activity_count` | always |
| postgres | `postgresql.connection.rejected` | counter, `{connection}` | `reason` (`too_many_clients`) | `postgresql_connection_rejected_total` | after the first refusal |
| postgres | `postgresql.lock.waits` | gauge, `{lock}` | `postgresql.lock.mode`, `db.collection.name` | `postgresql_lock_waits` | always |
| postgres | `postgresql.lock.wait_time` | histogram, `s` | `db.collection.name` | `postgresql_lock_wait_time_seconds_*` | after the first lock wait |
| postgres | `postgresql.sequential_scans` | counter, `{sequential_scan}` | `db.namespace`, `db.collection.name` | `postgresql_sequential_scans_total` | a scanned table has no index |
| postgres | `postgresql.index.scans` | counter, `{scans}` | `db.namespace`, `db.collection.name`, `postgresql.index.name` | `postgresql_index_scans_total` | always |
| postgres | `postgresql.rows.scanned` | counter, `{row}` | `db.namespace`, `db.collection.name` | `postgresql_rows_scanned_total` | always (not the receiver's `postgresql.rows`, which counts live and dead rows) |
| postgres | `postgresql.operations` | counter, `1` | `operation` (`ins`, `upd`), `db.namespace`, `db.collection.name` | `postgresql_operations_total` | always |
| postgres | `postgresql.commits`, `postgresql.rollbacks` | counter, `1` | `db.namespace` | `postgresql_commits_total`, `postgresql_rollbacks_total` | always |
| postgres | `postgresql.statement.timeouts` | counter, `{statement}` | none | `postgresql_statement_timeouts_total` | after the first cancelled statement |
| postgres | `system.cpu.utilization` | gauge, `1` | none | `system_cpu_utilization_ratio` | always |
| postgres | `postgresql.index.build.progress` | gauge, `1` | `postgresql.index.name` | `postgresql_index_build_progress_ratio` | from the start of `CREATE INDEX CONCURRENTLY`; stays at 1 once done |
| pgbouncer | `pgbouncer.clients` | updowncounter, `{client}` | `state` (`active`, `waiting`, `idle`) | `pgbouncer_clients` | PgBouncer is on |
| pgbouncer | `pgbouncer.servers` | updowncounter, `{connection}` | `state` (`active`, `idle`) | `pgbouncer_servers` | PgBouncer is on |
| redis | `redis.keyspace.hits`, `redis.keyspace.misses` | counter, `{hit}`, `{miss}` | none | `redis_keyspace_hits_total`, `redis_keyspace_misses_total` | the cache is on |
| redis | `redis.commands.processed` | counter, `{command}` | none | `redis_commands_processed_total` | the cache is on |
| redis | `redis.commands` | gauge, `{ops}/s` | none | `redis_commands_per_second` | the cache is on |
| redis | `redis.keys.expired` | counter, `{event}` | none | `redis_keys_expired_total` | the cache is on |
| redis | `redis.db.keys` | gauge, `{key}` | `db` | `redis_db_keys` | the cache is on |
| redis | `redis.clients.connected` | updowncounter, `{client}` | none | `redis_clients_connected` | the cache is on |
| redis | `redis.memory.used` | gauge, `By` | none | `redis_memory_used_bytes` | the cache is on |

`error.type` values on `shop-api` are low-cardinality strings: `pool_timeout`, `too_many_clients`, `db_unavailable`, `pooler_timeout`, `statement_timeout`, `db_connection_lost`, `payment_error`, `payment_timeout`, `circuit_open`, `aborted`, and `429` for rate-limited requests. A request lost with its process (`aborted`) is not recorded in `http.server.request.duration` (the process died), but its trace is.

### Logs

All logs are structured: the body is the message line, everything else is attributes (structured metadata in Loki). Logs of a request carry `trace_id` and `span_id`. Request, application and Postgres logs for individual requests exist for the sampled and error requests described under *Traces*; Postgres also logs refused connections, cancelled statements and long lock waits for every request (rate-limited, without trace IDs when the request was not sampled).

| `service.name` | Messages (examples) | Key attributes |
|---|---|---|
| `shop-api` request log | `POST /api/checkout 503 4870ms` | `http.request.method`, `http.route`, `url.path`, `http.response.status_code`, `http.server.duration_ms`, `http.request.resend_count` (retry number), `db.query_count`, `user_agent.original`, `error.type`. WARN for 4xx declines and 429, ERROR for 5xx and aborted. |
| `shop-api` application | `Timed out acquiring connection from pool after 2000ms`; `Failed to open database connection: sorry, too many clients already`; `Query failed: canceling statement due to statement timeout (UPDATE inventory)`; `payment authorization timed out after 2000ms`; `provider returned 503 for payments-primary.example`; `circuit breaker open for payments-primary.example, payment authorization rejected without calling the provider`; `idempotency key reused, skipping duplicate charge`; `GC pressure: major collection took 480ms (heap used 410MiB of 472MiB limit)`; `circuit breaker opened / half-open / closed for …` | per event |
| `postgres` | `LOG:  duration: 312.481 ms  plan:` with `Seq Scan on reservations …` or `Index Scan using … on …`; repeated `LOG:  duration: 1.2 ms  statement: SELECT quantity, reserved FROM inventory WHERE sku = $1`; `FATAL:  sorry, too many clients already`; `ERROR:  canceling statement due to statement timeout`; `LOG:  process N still waiting for ShareLock on transaction … after 1000.114 ms`; `CREATE INDEX CONCURRENTLY … completed`; `received fast shutdown request`; `database system is ready to accept connections (max_connections = 150)` | `postgresql.sqlstate`, `db.collection.name` |
| `k8s-events` | `Scaled up replica set shop-api-6d8f9c7b4 from 1 to 2`; `Created pod: …`; `Container created`; `Container started`; `Container image "registry.wintergear.example/shop-api:2026.11.2" already present on machine and can be accessed by the pod`; `Stopping container shop-api`; `Container shop-api was OOMKilled (exit code 137), memory limit 512Mi`; `Memory cgroup out of memory: Killed process …`; `Back-off restarting failed container …`; `Rolling restart triggered by CronJob shop-api-restart`; `Scheduled CronJob shop-api-restart: rolling restart every 5 min` (reason `CronJobScheduled`; `CronJobDeleted` when removed); `Rolling out configuration revision 3 to 2 pod(s)` | `k8s.event.reason`, `k8s.event.type` (`Normal`, `Warning`), `k8s.object.kind`, `k8s.object.name`, `k8s.pod.label.version` (the `service.version` of the pod, on Pod events) |
| `redis` | `Ready to accept connections tcp`; `12000 keys expired in the active expire cycle (db0): all keys shared one TTL` | none |
| `pgbouncer` | `process up: PgBouncer …`; `stats: 412 xacts/s, …`; `closing because: query_wait_timeout (age=2s)` | none |

### Traces

Head-sampled at about 1% of requests, plus error requests up to a per-tick cap (and a per-error-type cap, so rare errors are not crowded out by common ones). Exemplars on `http.server.request.duration` only reference kept traces. Span names follow semantic conventions, plus two internal spans: `db.availability_check` and `pool.acquire`.

| Request | Span tree (all children of the request span unless indented) |
|---|---|
| availability, new release | `GET /api/products/{id}/availability` → `pool.acquire`, `db.availability_check` → `SELECT reservations` |
| availability, legacy release | … `db.availability_check` → N × `SELECT inventory` (3–15, each short) |
| availability, patched legacy | … `db.availability_check` → 1 × `SELECT inventory` (batched) |
| a read with the cache on | `GET` (client span, `db.system.name=redis`, `cache.result`); on a miss the database spans follow |
| `POST /api/checkout`, `inside-transaction` | `pool.acquire`, `db.availability_check`, `BEGIN`, `UPDATE inventory` (lock wait as span events `lock.wait.start` / `lock.acquired`), `POST` (payment, client span with `server.address`), `INSERT orders`, `COMMIT` |
| `POST /api/checkout`, `short-transaction` | `pool.acquire`, `db.availability_check`, `BEGIN`, `UPDATE inventory`, `COMMIT`, `POST`, `pool.acquire`, `BEGIN`, `UPDATE orders`, `COMMIT` |
| payment guard and open breaker | no `POST` child; a `circuit_open` event on the request span; `error.type=circuit_open` |
| payment timeout under the guard | `POST` ends at 2 s with `error.type=timeout` |
| pool exhausted, connection refused | `pool.acquire` ends in error (`pool_timeout`, `too_many_clients`, …); no SQL spans follow |
| request lost with its process | spans end abruptly at the kill time with `error.type=aborted` (an in-flight payment shows an unfinished `POST`) |

## Changes to the conventions made in step 2

- `lab.source` is **not set** by the generator: a value like `synthetic` would reveal that the data is not real, which the no-giveaway test forbids. Smoke tests still set it.
- `lab.run_id` has the form `r-YYYYMMDD-HHMMSS` (UTC start of the run) so that runs started on the same day do not share an ID.
- Release display names are fixed (table above).
