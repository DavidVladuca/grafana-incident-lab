# Observability stack

Local Grafana, Prometheus, Loki, Tempo and an OpenTelemetry Collector in Docker Compose. Everything sends OTLP to the collector; Grafana is pre-provisioned with linked metrics, logs and traces. Design and rationale: `docs/plans/step-1-observability.md`. What producers must emit: `docs/telemetry-conventions.md`.

## Requirements

- Docker Desktop, with **at least 6 GB memory** assigned (Settings → Resources).
- Node 20+ (scripts have no dependencies).

## Run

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
docker-compose.yml          profiles: observability (step 1), sim (step 2), game (step 3); app (later)
.env.example                pinned image tags, ports, admin password
observability/              one folder of config per service
scripts/obs.mjs             compose wrapper behind the npm obs:* scripts
scripts/wait-ready.mjs      polls readiness endpoints
scripts/smoke.mjs           end-to-end test of the pipe
sim/                        the telemetry generator (step 2), see below
scripts/sim*.mjs            sim:* scripts and sim:smoke
controller/                 the game controller (step 3), see below
scripts/game.mjs            game:* scripts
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
- **Grafana does not show a new or changed dashboard.** File-provisioned dashboards are read at start on this setup: `docker restart incidentlab-grafana-1`. (Dashboards are generated by `node server/scripts/build-simulator-dashboard.mjs` and, for players, `npm run dashboards:build`.)
- **Data is missing for the first minutes of a run.** Backfill is capped at 25 minutes because Prometheus drops samples older than 30 minutes. Tempo's span-metrics and service graph start at "now".
- **Metrics show up under old instances.** Pods are replaced by every deploy; a new run starts a new `lab_run_id`. `npm run obs:reset` clears everything.

## Game controller (step 3)

`game-controller` runs one game at a time: it starts a telemetry run at the incident-1 state, offers each incident's four choices once the root cause is diagnosed, applies the chosen action to the simulator, waits for it to settle, moves to the next incident, then plays the verification and recurrence runs and produces the final report. The pure game logic (`applyAction`, diagnosis, `score`) is in `src/sim/`; the plan is `docs/plans/step-3-game-engine.md`.

```
npm run game:up                 # controller in Docker (profile "game"), API on http://localhost:4500; needs obs:up and sim:up first
npm run game:dev                # or: on the host with node --watch (SIM_URL defaults to http://127.0.0.1:4400)
npm run game:play               # plays one game through the API and prints a transcript (default: the path that ends Resilient)
npm run game:play -- --noise    # also tries wrong and real-but-not-root diagnoses and an early action
npm run game:down
```

All timing lives in `server/controller/config.ts`. `CONTROLLER_TIME_SCALE` (in `server/.env`, or in the shell when running `game:up`) scales the waits the player sits through (hold after a fix, verification, recurrence); `0.1` gives a quick game. The simulator's own transitions (deploys, index builds) are always waited out.

### Controller API (127.0.0.1:4500)

| Method | Path | Result |
|---|---|---|
| `GET` | `/health` | `200` when the controller is up and the simulator is reachable |
| `POST` | `/game/start` | `{ seed? }` starts a new game (replacing any running one) and returns the game view |
| `GET` | `/game` | `{ running, gameId, runId, phase, phaseEndsAt, incident: { number }, catalog, diagnosis, choices, report }` (no symptoms or incident names: the lab shows a brief per incident); `runId` is the current `lab.run_id` for dashboards |
| `GET` | `/game/customer` | what customers experience right now for the current run (per route: request rate, 2xx/5xx/429 shares, p50/p95; orders per minute; payment failure share), read from Prometheus and cached for 5 s. `{ running: false }` without a game; `502` if Prometheus is unreachable (`PROMETHEUS_URL`, default `http://127.0.0.1:9090`) |
| `POST` | `/game/diagnosis` | `{ diagnosis }` (a catalog name) → `{ verdict: primary | real-not-root | wrong, message, solved, game }`; retries are unlimited |
| `POST` | `/game/action` | `{ choice: "c1".."c4" }`; `409` until the root cause is found |
| `GET` | `/game/report` | `409` until `phase` is `finished`; then the health tier, V and R issues, per-incident diagnosis stats and the revealed answers |
| `POST` | `/game/stop` | ends the game and stops the run |

Phases: `diagnosing` → `choosing` → `settling` → `holding` → next incident (`diagnosing`), and after incident 3 `verification` → `recurrence` → `finished`. The API returns only player-safe text (choice titles, catalog names, verdicts); outcomes, notes, health and answer keys appear only in the final report.

**Controller troubleshooting.** `game:up` says the simulator is not reachable: run `npm run sim:up`. After editing `server/sim` or `server/controller` code, restart the container (`docker restart incidentlab-game-controller-1`): the code is bind-mounted but read at start. Port 4500 busy: change `CONTROLLER_PORT` in `server/.env`.

## Troubleshooting

- **`docker` can't connect / "Is Docker Desktop running?"** Start Docker Desktop and retry.
- **`obs:up` times out, containers restart or exit with code 137.** Out of memory: raise Docker Desktop memory to at least 6 GB. Check with `npm run obs:logs`.
- **Port already in use.** Change the port in `server/.env` (for example `GRAFANA_PORT`) and run `obs:up` again.
- **`obs:smoke` fails on one signal.** The failing line names it. Check that service's logs (`docker logs incidentlab-<service>-1`) and *Stack health* for refused or failed exports. A failing "promoted labels" or "index labels" line means the Prometheus or Loki config drifted from `docs/telemetry-conventions.md`.
- **A metric is missing in Prometheus.** Names are rewritten: dots become underscores and a unit suffix is added (see the conventions doc). Data older than 30 minutes is dropped.
- **Log noise on startup.** Tempo's `no jobs found` and Loki's `empty ring` messages are harmless.
- **Config edits on Windows ignored or broken.** Files must have LF line endings (`.gitattributes` enforces this on checkout). Re-checkout the file if it has CRLF.
- **Start from scratch.** `npm run obs:reset`, then `npm run obs:up`.

## Player dashboards and the Internal folder (step 4)

Grafana has two provisioned folders. **WinterGear** holds the four dashboards players use (overview, shop-api, PostgreSQL, Kubernetes), generated by `npm run dashboards:build` from `server/scripts/build-player-dashboards.mjs` (edit the script, not the JSON; a test fails when they differ). Every query is scoped to the run through a hidden `run` variable: the lab opens `http://localhost:3000/d/wg-overview?var-run=<runId>`, and without the parameter the newest run is used. **Internal** holds the author dashboards. Folder permissions cannot be provisioned from files, so `obs:up` runs `server/scripts/grafana-init.mjs` after Grafana is ready: it restricts Internal to Admin and checks the result as an anonymous player. Run it by hand if you start Grafana another way. `obs:smoke` checks that anonymous players see exactly the four player dashboards and get HTTP 403 on the Internal ones.

## Real backend (step 5, in progress)
- `npm run lab:up -- --backend real` — a whole lab on the real backend: the stack, `real:up`, the generator stopped (only one backend emits) and the game controller pointed at `lab-operator`. `lab:up` (or `--backend sim`) goes back to the generator and stops the cluster's traffic. The API both backends implement is `docs/backend-api.md`; `BACKEND_URL` is the controller's only switch.
- `npm run test:backend:real` — the control API contract test (`test/backend/contract.test.ts`) against the generator and a running `lab-operator`. `npm test` runs it against the generator alone.
- `npm run real:up` / `real:down` / `real:status` — the kind cluster `prod` on the stack's Docker network with the in-cluster agent (needs `obs:up`). `real:up` builds the images, deploys WinterGear (Postgres, shop-api, k6, the mock payment providers) and `lab-operator` (the control API on http://127.0.0.1:4410, same as the generator's); `real:up -- --reset` recreates shop-api and k6. Start a run with `POST /run` (body as for the generator, plus `warmupMinutes`).
- `npm run real:spike` — capacity spike: throwaway kind cluster, minimal API, Postgres and k6 at the generator's traffic levels; prints achieved rates, CPU and memory (`--case x1|x5|x5-otel|x5-half|x5-lite`, `--keep`). Needs Docker Desktop running; downloads kind v0.33.0 (checksum-checked) into `server/real/.tools` if it is not installed. Results: `docs/plans/step-5-real-system.md`.
- `npm run real:smoke` — plays the start of incident 1 on the real backend (about 11 minutes) and checks metrics, logs, traces, the real OOMKilled, the rollback and the giveaway scan. Needs `obs:up` and `real:up`.
- `npm run real:smoke:x5` — incident 2 at ×5 on the real backend (about 6 minutes): saturated database, then the index build.
- `npm run real:smoke:mech` — the mechanisms of incidents 2 and 3 on the real backend at ×1 (about 10 minutes): index build, Postgres restart, PgBouncer, slow provider, guard and short transaction. Needs `obs:up` and `real:up`.
- `npm run real:smoke:controls` — the cache (Redis, one shared expiry), the checkout limiter, client retries with and without back-off, the statement timeout and the rolling-restart CronJob on the real backend at ×1 (about 15 minutes). Needs `obs:up` and `real:up`.
