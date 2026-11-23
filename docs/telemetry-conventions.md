# Telemetry conventions

The contract between **producers** (step 2 synthetic generator, step 5 real services) and **consumers** (dashboards, the game). Shared document: tell the other person before changing it. Config that must stay in sync with this file: `server/observability/prometheus/prometheus.yml` (`otlp.promote_resource_attributes`) and `server/observability/loki/config.yaml` (`limits_config.otlp_config`). `npm run obs:smoke` fails if they drift.

Everything is sent as OTLP to the collector (`localhost:4317` gRPC, `localhost:4318` HTTP; `otel-collector:4317` inside `lab-net`). The collector does not rewrite attributes, so producers must follow this document.

## Resource attributes (on every signal)

| Attribute | Example | Prometheus label | Loki index label | Notes |
|---|---|---|---|---|
| `service.name` | `checkout-api` | `job` (see below) | `service_name` | The simulated service, never "synthetic-generator" |
| `service.namespace` | `wintergear` | `service_namespace` | `service_namespace` | |
| `service.version` | `2026.11.2` | `service_version` | no (structured metadata) | **Player-facing version string.** Internal release IDs (`new-leaky`, `legacy`) must never appear in telemetry |
| `service.instance.id` | `checkout-api-1` | `instance` | no (structured metadata) | Replica |
| `deployment.environment.name` | `production` | `deployment_environment_name` | `deployment_environment_name` | Fiction: the player is on call for prod |
| `cloud.region` | `eu-west-1` | `cloud_region` | `cloud_region` | **The only region in the story.** Keep the attribute so multi-region stays possible |
| `lab.run_id` | `r-20261123-1` | `lab_run_id` | no (structured metadata) | Isolates one run; hide from player dashboards |
| `lab.source` | `synthetic` / `real` | no (only in `target_info`) | no (structured metadata) | Debugging only |

**`job` is `<service.namespace>/<service.name>`.** Prometheus builds it that way when a namespace is set, so dashboards filter on `job="wintergear/checkout-api"`, not `job="checkout-api"`. Verified on Prometheus v3.16 (`obs:smoke` checks it).

Loki index labels are exactly `service_name`, `service_namespace`, `deployment_environment_name`, `cloud_region`. Everything else, including `trace_id`, `span_id`, `service.version`, `service.instance.id` and `lab.run_id`, is structured metadata: query it with a pipeline filter, e.g. `{service_name="checkout-api"} | trace_id="<id>"` or `| lab_run_id="r-20261123-1"`. Dots in names become underscores.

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

The full metric catalogue (which metrics each service emits for each incident) is written in step 2, using these rules.
