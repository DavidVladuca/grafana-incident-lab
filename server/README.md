# Observability stack

Local Grafana, Prometheus, Loki, Tempo and an OpenTelemetry Collector in Docker Compose. Everything sends OTLP to the collector; Grafana is pre-provisioned with linked metrics, logs and traces. Design and rationale: `docs/plans/step-1-observability.md`. What producers must emit: `docs/telemetry-conventions.md`.

## Requirements

- Docker Desktop, with **at least 6 GB memory** assigned (Settings → Resources).
- Node 20+ (scripts have no dependencies).

## Run

`npm run lab:up` starts what the lab needs (this stack and the telemetry generator below) and waits until both answer; `npm run lab:down` stops them. To run the stack alone:

```powershell
npm run obs:up       # start everything and wait until all services are ready
npm run obs:smoke    # end-to-end check: metric + log + trace through the collector
npm run obs:down     # stop, keep stored telemetry
npm run obs:reset    # stop and DELETE all stored telemetry and Grafana state
npm run obs:logs     # follow all container logs
```

The first `obs:up` creates `server/.env` from `server/.env.example` and prints a random Grafana admin password. `.env` is git-ignored; the image versions in `.env.example` are pinned so both machines run the same stack.

## Endpoints

All ports are bound to `127.0.0.1` only.

| What | URL |
|---|---|
| Grafana | http://localhost:3000 |
| Prometheus | http://localhost:9090 |
| Loki | http://localhost:3100 |
| Tempo | http://localhost:3200 |
| OTLP gRPC / HTTP (send telemetry here) | `localhost:4317` / `http://localhost:4318` |
| Collector health | http://localhost:13133 |

## Access

- **Players:** open Grafana, no login. Anonymous Viewer with Explore; they cannot save dashboards.
- **Authors:** sign in as `admin` with `GRAFANA_ADMIN_PASSWORD` from `server/.env`. The *Internal → Stack health* dashboard shows whether the pipe or the producer is at fault.

## Layout

```
docker-compose.yml          profiles: observability (step 1), sim (step 2); app (later)
.env.example                pinned image tags, ports, admin password
observability/              one folder of config per service
scripts/obs.mjs             compose wrapper behind the npm obs:* scripts
scripts/wait-ready.mjs      polls readiness endpoints
scripts/smoke.mjs           end-to-end test of the pipe
sim/                        the telemetry generator (step 2), see below
scripts/sim*.mjs            sim:* scripts and sim:smoke
```

Config files are bind-mounted read-only; edit them, then `docker compose --env-file server/.env -f server/docker-compose.yml --profile observability up -d --force-recreate <service>`. Dashboards and data sources are provisioned from files only; changes made in the Grafana UI are not kept.

## Telemetry generator (step 2)

`telemetry-sim` plays the part of the WinterGear system: it takes a `SystemState` (the 18 configuration fields of the design) plus a `Scenario` (traffic multiplier, payment provider condition) and continuously sends the metrics, logs and traces that system would produce to the collector. Design and rationale: `docs/plans/step-2-synthetic-generator.md`. Every metric, log and span it emits is listed in `docs/telemetry-conventions.md`.

```powershell
npm run obs:up                 # the stack first
npm run sim:up                 # generator in Docker (profile "sim"), control API on http://localhost:4400
npm run sim:dev                # or: the generator on the host with node --watch (same port: use one of the two)
npm run sim:run -- --seed 7    # start a new run (default: incident-1 state, 20 minutes of backfill)
npm run sim:state n-AA         # dev helper: load a design node's state and apply it
npm run sim:scenario incident-3
npm run sim:status             # what the model thinks is happening (pods, heap, pools, queues; for us, not players)
npm run sim:smoke              # end-to-end check against the running stack
npm run sim:down
```

`sim:up` starts a default run on its own: 20 minutes of healthy history on the previous release, then the starting state (n-root, incident 1) rolls out as a real deploy. Grafana shows traffic within seconds. The author-only dashboard **Internal → Simulator** has a panel for every catalogue metric; its **Run** selector picks which run to look at (pick the newest `r-…` run; `smoke-…` runs come from `sim:smoke`).

### Control API (127.0.0.1:4400)

| Method | Path | Does |
|---|---|---|
| `GET` | `/health` | `200` while the tick loop runs |
| `POST` | `/run` | `{ seed?, runId?, state?, scenario?, backfillMinutes? }` (0–25) starts a new run |
| `POST` | `/stop` | stops emitting |
| `GET` | `/state` | run ID, `SystemState`, `Scenario`, last planned transitions, runtime (pods, heap, pools, queues) |
| `PUT` | `/state` | a full `SystemState`; `400` with reasons if invalid; returns the planned transitions (rolling deploy, index build, …) |
| `PUT` | `/scenario` | a full `Scenario` |
| `POST` | `/scenario/preset/{name}` | `baseline`, `incident-1`, `incident-2`, `incident-3`, `verification`, `recurrence` |

Nothing here is reachable from Grafana, and the `runtime` section of `GET /state` is never for players. Same seed and same state timeline give the same telemetry, apart from the wall-clock offset.

### Tuning and tests

Every tunable number is in `server/sim/calibration.ts`; the thresholds the tests check against are in `server/sim/test/thresholds.ts`. `npm test` runs the contract, OTLP, model, mechanism, evidence (one test per design evidence description), no-giveaway, determinism and backfill tests without Docker. When the model looks wrong, change the calibration first.

### Generator troubleshooting

- **`sim:up` says the collector is not reachable.** Run `npm run obs:up` first. Stop the generator (`sim:down`) before `obs:down`, or Docker cannot remove the network.
- **Port 4400 already in use.** `sim:up` and `sim:dev` use the same port; run only one of them, or change `SIM_PORT` in `server/.env`.
- **Grafana does not show a new or changed dashboard.** File-provisioned dashboards are read at start on this setup: `docker restart incidentlab-grafana-1`. (Dashboards are generated by `node server/scripts/build-simulator-dashboard.mjs`.)
- **Data is missing for the first minutes of a run.** Backfill is capped at 25 minutes because Prometheus drops samples older than 30 minutes. Tempo's span-metrics and service graph start at "now".
- **Metrics show up under old instances.** Pods are replaced by every deploy; a new run starts a new `lab_run_id`. `npm run obs:reset` clears everything.

## Troubleshooting

- **`docker` can't connect / "Is Docker Desktop running?"** Start Docker Desktop and retry.
- **`obs:up` times out, containers restart or exit with code 137.** Out of memory: raise Docker Desktop memory to at least 6 GB. Check with `npm run obs:logs`.
- **Port already in use.** Change the port in `server/.env` (for example `GRAFANA_PORT`) and run `obs:up` again.
- **`obs:smoke` fails on one signal.** The failing line names it. Check that service's logs (`docker logs incidentlab-<service>-1`) and *Stack health* for refused or failed exports. A failing "promoted labels" or "index labels" line means the Prometheus or Loki config drifted from `docs/telemetry-conventions.md`.
- **A metric is missing in Prometheus.** Names are rewritten: dots become underscores and a unit suffix is added (see the conventions doc). Data older than 30 minutes is dropped.
- **Log noise on startup.** Tempo's `no jobs found` and Loki's `empty ring` messages are harmless.
- **Config edits on Windows ignored or broken.** Files must have LF line endings (`.gitattributes` enforces this on checkout). Re-checkout the file if it has CRLF.
- **Start from scratch.** `npm run obs:reset`, then `npm run obs:up`.
