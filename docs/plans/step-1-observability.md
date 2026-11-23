# Step 1 — Observability stack

Goal: one command starts a local Grafana that already has metrics, logs and traces wired up and linked to each other, ready to receive telemetry from anything we build later (the synthetic generator in step 2, real services in step 5).

Step 1 does **not** produce lab telemetry, inject issues or touch the lab UI. It delivers the pipe, the conventions for what flows through it, and a test proving the pipe works.

## Definition of done

- [x] `npm run obs:up` starts the stack on a clean machine (Windows + Docker Desktop) and returns when every service is ready.
- [x] Grafana opens at `http://localhost:3000` with Prometheus, Loki and Tempo already configured, each passing its health check.
- [x] A player can open Grafana without logging in and use Explore. Authors log in as admin.
- [x] `npm run obs:smoke` sends one metric, one log and one trace through the collector, then confirms all three can be queried, and that the log links to the trace by trace ID.
- [x] From a trace in Grafana you can jump to its logs; from a log line you can jump to its trace.
- [x] `npm run obs:reset` wipes all stored telemetry and returns to an empty stack.
- [ ] `docs/telemetry-conventions.md` is agreed by both of us.
- [x] `server/README.md` explains how to run, reset and troubleshoot.

## Architecture

```
            (step 2: synthetic generator)     (step 5: real api, db, provider, k6)
                          \                        /
                           OTLP gRPC :4317 / HTTP :4318
                                       │
                              ┌────────▼────────┐
                              │  OTel Collector │  single ingest point
                              └──┬─────┬─────┬──┘
                         metrics │ logs│     │traces
                                 ▼     ▼     ▼
                         Prometheus  Loki   Tempo ──(service graph + span metrics)──▶ Prometheus
                                 ▲     ▲     ▲
                                 └─────┴─────┴──── Grafana :3000 (queries only)
```

Decisions and why:

| Decision | Reason |
|---|---|
| **Everything sends OTLP to the collector, nothing else** | Step 2 and step 5 plug in identically. Swapping synthetic for real telemetry never touches Grafana or the backends. |
| **Separate Prometheus / Loki / Tempo containers**, not the all-in-one `grafana/otel-lgtm` image | We need control over label promotion, retention, exemplars, out-of-order ingestion and reset. The all-in-one image is fine for demos but hides that config. |
| **Native OTLP ingestion** in Prometheus (≥ 3.0) and Loki (≥ 3.0) | No extra exporters or translation layers to maintain. |
| **Docker Compose with profiles** | `observability` now; `sim` (step 2) and `app` (step 5) later, in the same file and network. |
| **Grafana provisioned from files only** | Data sources and dashboards live in git with fixed UIDs. No hand-clicked state that gets lost on reset. |
| **Node scripts (no bash)** for smoke test and helpers | Works on Windows without WSL tricks, and the repo already uses Node. |

## Repository layout

```
docs/
  plans/step-1-observability.md      # this file
  telemetry-conventions.md           # NEW, co-owned contract
server/
  docker-compose.yml
  .env.example                       # image tags, ports, admin password
  README.md
  observability/
    otel-collector/config.yaml
    prometheus/prometheus.yml
    loki/config.yaml
    tempo/config.yaml
    grafana/
      grafana.ini
      provisioning/
        datasources/datasources.yaml
        dashboards/dashboards.yaml   # folder providers
      dashboards/
        internal/stack-health.json   # authors only
        incidents/                   # empty, filled in later steps
  scripts/
    obs.mjs                          # compose wrapper used by npm obs:* scripts
    lib.mjs                          # shared env/endpoint helpers
    wait-ready.mjs
    smoke.mjs
.gitattributes                       # NEW: force LF for yaml/json/mjs
```

`server/` is owned by whoever builds the backend; `docs/telemetry-conventions.md` is shared, so tell the other person before changing it.

## Components

Pin every image to an exact tag in `.env` (never `latest`), so both machines run identical versions. Pick the current stable tags when building and record them there.

| Service | Image | Minimum | Host port (bound to 127.0.0.1) | Memory cap |
|---|---|---|---|---|
| Grafana | `grafana/grafana` | 11.x | 3000 | 512 MiB |
| Prometheus | `prom/prometheus` | 3.0 | 9090 | 1 GiB |
| Loki | `grafana/loki` | 3.0 | 3100 | 1 GiB |
| Tempo | `grafana/tempo` | 2.4 (built against 3.1) | 3200 | 1 GiB |
| OTel Collector | `otel/opentelemetry-collector-contrib` | recent | 4317, 4318, 13133 | 512 MiB |

All ports bind to `127.0.0.1` so nothing is reachable from the network. Memory caps keep the stack from starving the lab services we'll add later, which will have deliberately tight limits of their own. Docker Desktop needs at least 6 GB assigned.

### OTel Collector — `otel-collector/config.yaml`

- **Receivers:** `otlp` on gRPC 4317 and HTTP 4318 (with CORS allowed from `http://localhost:5173`, in case the lab UI ever sends browser telemetry).
- **Processors:** `memory_limiter` → `batch`. Nothing that rewrites attributes; producers are responsible for following the conventions.
- **Exporters:**
  - metrics → `otlphttp/prometheus` at `http://prometheus:9090/api/v1/otlp`
  - logs → `otlphttp/loki` at `http://loki:3100/otlp`
  - traces → `otlp/tempo` at `tempo:4317` (insecure, internal network)
- **Extensions:** `health_check` on 13133 for readiness.
- **Own telemetry:** collector exposes its internal metrics; Prometheus scrapes them for the stack-health dashboard.

### Prometheus — `prometheus/prometheus.yml`

- Flags: `--web.enable-otlp-receiver`, `--web.enable-remote-write-receiver` (for Tempo's metrics generator), `--enable-feature=exemplar-storage`, `--storage.tsdb.retention.time=48h`.
- `otlp.promote_resource_attributes`: the resource attributes listed as *labels* in the conventions (below). Everything else stays in `target_info`.
- `storage.tsdb.out_of_order_time_window: 30m` — step 2's generator may emit slightly late or backdated samples; without this they are dropped silently.
- Scrape jobs: itself, the collector's internal metrics, Loki, Tempo, Grafana. Add a commented placeholder job for the future lab controller.

### Loki — `loki/config.yaml`

- Single-binary mode, filesystem storage in a named volume, schema v13 with TSDB index.
- `limits_config`: `allow_structured_metadata: true`, retention 48h with the compactor enabled.
- `otlp_config`: promote only the resource attributes marked as *index labels* in the conventions. Everything else (including `trace_id`, `span_id`) becomes structured metadata, which is queryable without inflating the index.
- Unordered writes on (default), for the same reason as Prometheus.

### Tempo — `tempo/config.yaml`

- Monolithic mode (default `target: all`, no Kafka needed), local storage in a named volume. Pinned to Tempo 3.x, where the 2.x `compactor:` and `ingester:` blocks no longer exist: retention is `overrides.defaults.compaction.block_retention` plus `backend_scheduler.provider.compaction.compaction.block_retention` and `backend_worker.compaction.block_retention` (all `48h`).
- OTLP gRPC receiver on 4317 (internal only). Startup logs contain harmless `no jobs found` / `empty ring` noise from the single-binary scheduler.
- `metrics_generator` with `service-graphs` and `span-metrics` processors, remote-writing to Prometheus, with exemplars on. This gives Grafana a service map and RED metrics from traces for free in later steps.
- Enable both processors in `overrides.defaults`.

### Grafana

**`grafana.ini`** (or the equivalent `GF_*` env vars in compose):

- `[auth.anonymous] enabled = true`, `org_role = Viewer` — the player's access.
- `[users] viewers_can_edit = true` — lets Viewers use Explore without being able to save dashboards. *(Verified on Grafana 13.3.1: the setting still works — anonymous users get `datasources:explore` and `datasources:query` but cannot create or save dashboards — but Grafana logs a deprecation warning ("upgrade viewers to editors"). If a future version removes it, the fallback is anonymous `Editor` with provisioned dashboards marked non-editable.)*
- `[security] admin_user` / `admin_password` from `.env`; `allow_embedding = true` so the lab can show Grafana in an iframe if we choose to (see open decisions).
- `[analytics] reporting_enabled = false`, `check_for_updates = false`; `[news] news_feed_enabled = false`.
- Default home dashboard: none yet; set when the first incident dashboard exists.

**`datasources.yaml`** — fixed UIDs `prometheus`, `loki`, `tempo` (dashboards will reference these forever, so never change them). Not editable from the UI.

| Data source | Correlation settings |
|---|---|
| Prometheus | `exemplarTraceIdDestinations` → Tempo (`trace_id`) |
| Loki | `derivedFields`: match `trace_id` in structured metadata → link to Tempo |
| Tempo | `tracesToLogsV2` → Loki, filter by trace ID, map `service.name`; `tracesToMetrics` → Prometheus; `serviceMap` → Prometheus; `nodeGraph` enabled |

**`dashboards.yaml`** — two file providers:

- `Internal` folder ← `dashboards/internal/` (stack health; anonymous Viewers can currently still open it — folder permissions are not provisionable from files, so restricting it to admins is a later step).
- `Incidents` folder ← `dashboards/incidents/` (empty now; per-incident dashboards land here in later steps). `allowUiUpdates: false` so players can't change them.

**`stack-health.json`** — a small dashboard for us, not players: collector accepted/refused spans, metric points and log records; Prometheus, Loki and Tempo ingestion rates; and container up/down. When something looks wrong in a later step, this tells us whether the pipe or the producer is at fault.

### Docker Compose

- Project name `incidentlab`; one named network `lab-net`. Every future service joins it and sends to `otel-collector:4317`.
- All five services in profile `observability`. `npm` scripts pass `--profile observability`.
- Named volumes: `prometheus-data`, `loki-data`, `tempo-data`, `grafana-data`. Config files bind-mounted read-only.
- `restart: unless-stopped`.
- Health checks only where the image ships a shell tool (Prometheus, Grafana). Loki, Tempo and the collector use minimal images without one; `wait-ready.mjs` polls their readiness endpoints from the host instead.
- Step 1 does **not** mount the Docker socket. That comes with the controller, and only on localhost.

### npm scripts (root `package.json`)

| Script | Does |
|---|---|
| `obs:up` | `docker compose ... --profile observability up -d`, then `wait-ready.mjs` |
| `obs:down` | stop containers, keep data |
| `obs:reset` | `down -v`, deleting all stored telemetry |
| `obs:logs` | follow all container logs |
| `obs:smoke` | run `smoke.mjs` |

### Scripts

**`obs.mjs`** wraps `docker compose` for `obs:up/down/reset/logs` (creates `server/.env` from `.env.example` with a random admin password if missing). **`wait-ready.mjs`** polls the services defined in the compose file until all return 200 or a timeout expires, printing which service is still waiting: Grafana `/api/health`, Prometheus `/-/ready`, Loki `/ready`, Tempo `/ready`, collector `:13133`.

**`smoke.mjs`**, zero dependencies (uses `fetch` and OTLP/HTTP JSON):

1. Generate a random trace ID and a unique `lab.run_id`.
2. POST one span, one log record carrying that trace ID, and one gauge metric to `http://localhost:4318/v1/{traces,logs,metrics}`, all with the standard resource attributes from the conventions.
3. Poll until found, with a timeout:
   - Tempo `GET /api/traces/<traceId>`
   - Loki `query_range` for `{service_name="smoke-test"}` and check the returned line carries the trace ID
   - Prometheus `query` for the metric filtered by `lab_run_id`, and check the promoted labels are present (this is how we catch label-promotion config mistakes)
4. Check `GET /api/datasources/uid/{prometheus,loki,tempo}/health` through Grafana.
5. Print a pass/fail table and exit non-zero on failure, so it can run in CI later.

## Telemetry conventions (contents of `docs/telemetry-conventions.md`)

This is the contract between producers (step 2 and step 5) and consumers (dashboards, the game). Write the full version as its own doc in step 1; the main points:

**Resource attributes on every signal**

| Attribute | Example | Prometheus label | Loki index label | Notes |
|---|---|---|---|---|
| `service.name` | `checkout-api` | yes (`job`, see note) | yes | The simulated service, never "synthetic-generator". **Prometheus sets `job` to `<service.namespace>/<service.name>`** (e.g. `wintergear/checkout-api`) when a namespace is present, so queries and dashboards filter on `job="wintergear/checkout-api"` (verified on Prometheus v3.16). |
| `service.namespace` | `wintergear` | yes | yes | |
| `service.version` | `2026.11.2` | yes | no | **Player-facing version string.** Internal release IDs (`new-leaky`, `legacy`) must never appear in telemetry; the mapping lives in the controller. |
| `service.instance.id` | `checkout-api-1` | yes (`instance`) | no | Replica |
| `deployment.environment.name` | `production` | yes | yes | Fiction: the player is on call for prod |
| `cloud.region` | `eu-west-1` | yes | yes | Single region at first; keeps the door open for multi-region scenarios |
| `lab.run_id` | `r-20261123-1` | yes | no | Lets us isolate one run; hidden from player dashboards |
| `lab.source` | `synthetic` / `real` | no | no | Debugging only, kept out of labels so players don't see it in dropdowns |

**Rules**

- Metric names follow OpenTelemetry semantic conventions (`http.server.request.duration`, `db.client.connection.count`, `v8js.memory.heap.used`, ...). The doc lists the OTel name and the resulting Prometheus name side by side, since Prometheus rewrites them (dots → underscores, unit suffixes added).
- Units are always set (`s`, `By`, `{request}`), never baked into names.
- High-cardinality values (user IDs, order IDs, SKUs, trace IDs) go in span attributes or log structured metadata, never in metric labels or Loki index labels.
- Every log record emitted during a request carries `trace_id` and `span_id`.
- Latency metrics are histograms, not averages, so p95/p99 and exemplars work.
- Anything that would give away the answer (internal release IDs, "leak", "defect", fault flags) never appears in any signal.

The full metric catalogue (which metrics each service emits for each incident) is written in step 2, using these rules.

## Work breakdown (in order, each pushed to main when it works)

We commit straight to `main`, no PRs. Each item below is one commit or a small group of commits.

- Run `git config pull.rebase true` once per machine, and `git pull` before every push.
- Push at least daily; small commits keep conflicts small.
- Before pushing: `npm run build`, plus `npm run obs:smoke` once it exists for anything under `server/`.
- Never force-push `main`. Use a throwaway branch only for experiments.

1. **Repo prep** — `.gitattributes`, `docs/`, `server/` skeleton, `.env.example`, npm scripts as stubs. Also commit `grafana_incident_tree_v2.json` (currently untracked) so the design is versioned. `.gitignore` is already updated. *(~1 h)*
2. **Backends** — Compose file with Prometheus, Loki, Tempo and their configs; `wait-ready.mjs`. *(~half day)*
3. **Collector** — config and pipelines; the collector service in Compose. *(~2 h)*
4. **Grafana** — `grafana.ini`, provisioned data sources with correlations, dashboard providers, `stack-health.json`. *(~half day)*
5. **Smoke test** — `smoke.mjs` and `obs:smoke`. *(~half day)*
6. **Conventions + README** — `docs/telemetry-conventions.md`, `server/README.md` (run, reset, ports, troubleshooting). *(~2 h, read and agreed by both)*

Items 2–5 are sequential and sit in `server/`; item 6 can be written in parallel by the other person, since it's the part they'll consume.

## Decisions (settled before item 4)

1. **Players reach Grafana in a new browser tab** (not an iframe); `allow_embedding` stays on.
2. **Players are anonymous Viewers with Explore**; authors log in as admin (password from `server/.env`).
3. **Release display names:** not decided yet; placeholder table in `docs/telemetry-conventions.md` marked TODO.
4. **One region in the fiction: `eu-west-1`.**

<details><summary>Original options</summary>

1. **How players reach Grafana:** a new browser tab, or an iframe inside the lab UI. The iframe keeps everything in one window but costs screen space and needs `allow_embedding`. Recommendation: new tab first; the config already allows switching later.
2. **Player permissions:** anonymous Viewer with Explore (recommended), or anonymous Editor so players can build their own dashboards.
3. **Release display names:** the version strings each internal release maps to (e.g. `new-safe` → `2026.11.3`).
4. **Regions in the fiction:** one region, or EU + US from the start.

</details>

## Risks

- **Windows line endings** break YAML and container configs → `.gitattributes` with `eol=lf` in item 1.
- **Silent label-promotion mistakes** (attributes missing from Prometheus or Loki) → the smoke test checks the labels explicitly.
- **Version drift between our two machines** → exact image tags in `.env`.
- **Docker Desktop memory too low** → documented minimum in the README; `obs:up` prints a warning if the readiness wait times out.

## Out of scope for step 1

The synthetic generator, the controller and `applyAction`, player dashboards for incidents, issue injection, alerting rules, lab UI changes, and any deployment beyond localhost.
