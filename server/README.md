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
docker-compose.yml          profiles: observability (now); sim, app (later steps)
.env.example                pinned image tags, ports, admin password
observability/              one folder of config per service
scripts/obs.mjs             compose wrapper behind the npm obs:* scripts
scripts/wait-ready.mjs      polls readiness endpoints
scripts/smoke.mjs           end-to-end test
```

Config files are bind-mounted read-only; edit them, then `docker compose --env-file server/.env -f server/docker-compose.yml --profile observability up -d --force-recreate <service>`. Dashboards and data sources are provisioned from files only; changes made in the Grafana UI are not kept.

## Troubleshooting

- **`docker` can't connect / "Is Docker Desktop running?"** Start Docker Desktop and retry.
- **`obs:up` times out, containers restart or exit with code 137.** Out of memory: raise Docker Desktop memory to at least 6 GB. Check with `npm run obs:logs`.
- **Port already in use.** Change the port in `server/.env` (for example `GRAFANA_PORT`) and run `obs:up` again.
- **`obs:smoke` fails on one signal.** The failing line names it. Check that service's logs (`docker logs incidentlab-<service>-1`) and *Stack health* for refused or failed exports. A failing "promoted labels" or "index labels" line means the Prometheus or Loki config drifted from `docs/telemetry-conventions.md`.
- **A metric is missing in Prometheus.** Names are rewritten: dots become underscores and a unit suffix is added (see the conventions doc). Data older than 30 minutes is dropped.
- **Log noise on startup.** Tempo's `no jobs found` and Loki's `empty ring` messages are harmless.
- **Config edits on Windows ignored or broken.** Files must have LF line endings (`.gitattributes` enforces this on checkout). Re-checkout the file if it has CRLF.
- **Start from scratch.** `npm run obs:reset`, then `npm run obs:up`.
