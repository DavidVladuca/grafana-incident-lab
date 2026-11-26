# Backend control API

The game controller talks to one **backend** through this API and nothing else. Two backends implement it:

| Backend | Service | Address | What it is |
|---|---|---|---|
| `sim` (default) | `telemetry-sim` (`server/sim`) | `:4400` | the telemetry generator: a causal model that emits the signals |
| `real` | `lab-operator` (`server/real/operator`) | `:4410` | the same API in front of a kind cluster: WinterGear, Postgres, Redis, k6 |

Nothing in the controller, the lab UI, the game logic or the player dashboards may depend on which one runs. The shapes below are checked against both by `test/backend/contract.test.ts` (`npm test` runs it against the generator; `npm run test:backend:real` also runs it against a running `lab-operator`). Request validation is shared code (`src/sim/contract.ts`), so both backends return the same error texts.

Nothing here is reachable from Grafana or the lab UI's players. The `runtime` section of `GET /state` is for us only.

## Types

`SystemState` (18 fields), `Scenario` (traffic multiplier, provider conditions), `PresetName` (`baseline`, `incident-1`, `incident-2`, `incident-3`, `verification`, `recurrence`) and their validation are in `src/sim/contract.ts`. A **transition** is `{ kind, fields, description, durationSec }`: what a state change sets in motion (`rolling-deploy`, `scale`, `index-build`, `sidecar`, `config-rollout`, `restart-schedule`, …). The `kind` names are not a closed list and the controller never reads them; `fields` names the `SystemState` fields behind it.

## Endpoints

| Method | Path | Success | Errors |
|---|---|---|---|
| `GET` | `/health` | `200 { status: "ok", runId }` while a run is emitting | after `POST /stop`: `{ status: "stopped", runId }`, HTTP `503` from the generator (also before its first run) and HTTP `200` from the operator, which has to stay reachable to take the next run |
| `POST` | `/run` | `200` the run (below) | `400 { errors: string[] }` |
| `POST` | `/stop` | `200 { status: "stopped" }` | |
| `GET` | `/state` | `200` the status (below) | `404 { error }` before the first run |
| `PUT` | `/state` | `200 { runId, transitions }` | `400 { errors }` invalid state; `409 { error }` no run yet (real: also while the run is still resetting or warming up) |
| `PUT` | `/scenario` | `200 { scenario }` | `400 { errors }`; `409` no run yet |
| `POST` | `/scenario/preset/{name}` | `200 { scenario }` | `404 { error }` unknown preset; `409` no run yet |
| any | anything else | | `404 { error: "not found" }` |

CORS: `http://localhost:5173` and `http://127.0.0.1:5173` only. A body that is not JSON answers `400 { error }`.

### `POST /run`

Body, all optional: `{ seed?, runId?, state?, scenario?, backfillMinutes?, warmupMinutes? }`.

- `state`: a full `SystemState` (default: the incident 1 state). `scenario`: a preset name or a full `Scenario` (default `incident-1`). `backfillMinutes`: 0–25 (default 20). `seed`: number or string. `runId`: a string to use as `lab.run_id` instead of the generated `r-YYYYMMDD-HHMMSS`.
- Errors are collected, not first-fail: `state: …`, `scenario: …`, `backfillMinutes must be a number between 0 and 25`, `seed must be a number or a string`. The real backend adds `warmupMinutes must be a number between 0 and 60`.
- `warmupMinutes` is real only (default `WARMUP_MINUTES`, 10): minutes of baseline traffic on the previous release before the starting state is rolled out. The generator ignores it; its equivalent is `backfillMinutes`, which the real backend accepts and ignores (it cannot invent history).
- Response: `{ runId, seed, state, scenario, backfillMinutes, startedAt, transitions }` (real adds `warmupMinutes`).
- The run starts **on the previous release** (`legacy`, no leak) at the baseline scenario, and the requested starting state and scenario are applied after the history (generator) or the warm-up (real). A new run replaces the old one.

### `GET /state`

```json
{
  "runId": "r-20261126-143028",
  "time": "ISO timestamp of the backend's clock",
  "state": { "...": "SystemState as last applied" },
  "scenario": { "...": "Scenario as last applied" },
  "transitions": [ { "kind": "...", "fields": ["..."], "description": "...", "durationSec": 60 } ],
  "settled": false,
  "settledAt": "ISO timestamp, or null when the last change had no transition",
  "running": true,
  "runtime": { "pods": [ { "name": "shop-api-…", "version": "2026.11.2", "phase": "Running", "restarts": 0 } ] }
}
```

- **`settled`** is what the controller waits for. It is `true` once the transitions of the last applied state are over: every rollout complete, every pod ready, no index build or database restart running, no pooler or cache starting. A configuration change counts until it has reached every pod (the real backend waits the 90 s a mounted ConfigMap needs). On the real backend it is also `false` while the run is resetting or warming up.
- `transitions` are those of the **last** `PUT /state` (or of the start). `settledAt` is the generator's estimate of the end of the longest one; the real backend estimates the same way from the planned durations.
- `running` is `false` after `POST /stop`.
- **`phase`** (optional) says whether the run is ready: absent or `running` means ready; `resetting` and `warming` mean the backend is still getting the system ready (the incident does not exist yet); `failed` means the run could not start, with the reason in `error`. `warmupEndsAt` (ISO, optional) is when it expects to be ready. The generator never sets them (it is ready at once, with history backfilled); the real backend does. **The game controller reads these three fields**: after `POST /run` it holds the game in its `preparing` phase (the lab shows a waiting screen, diagnoses and actions are refused with 409) until the run is ready, and ends the game with the reason if the run failed.
- The rest is never read by the controller and differs by backend: the generator adds `seed`, `exporter`, heap, pools, queues and rates in `runtime`; the real backend adds `ready` and `lastTerminated` per pod.
- A real pod's `phase` is Kubernetes' (`Running`, `Pending`); the generator uses its own pod phases. Do not compare them.

### `PUT /state`

The body is a full `SystemState`. The backend diffs it against the current state, plans the transitions and returns them at once; slow operations (an index build, a Postgres restart, a pooler or cache starting) continue in the background and `settled` stays `false` until they end. Setting a field to its current value is a no-op with no transition. Every one of the 18 fields is a real change on the real backend, never a flag.

### `PUT /scenario` and presets

The scenario takes effect at once: traffic multiplier and provider conditions. On the real backend a changed multiplier restarts the load generator at the new rate.

### `POST /stop`

Stops traffic and emission; the run, its state and its history stay readable (`GET /state` works, `running: false`) and `GET /health` reports `status: "stopped"` until the next `POST /run`. The real backend leaves the cluster up (`npm run real:down` removes it).

## What the backends are free to differ in

- **Timing.** The generator plays a deploy in seconds of model time and fills history instantly; the real backend takes the real time (a rollout is a minute or two, a run's warm-up ten minutes). The controller only waits for `settled`.
- **Numbers.** The same state gives similar, not equal, telemetry. The live evidence suite and the parity report (step 5, item 7) are the check on how similar.
- **The run's first minutes.** The generator has up to 25 minutes of backfilled history on `POST /run`; the real backend has only what it has lived since the run started.
- **Telemetry names and labels are not free:** both emit what `docs/telemetry-conventions.md` lists.

## Choosing the backend

```powershell
npm run lab:up                     # backend sim (default)
npm run lab:up -- --backend real   # backend real: the generator is stopped, the cluster is brought up, the controller is pointed at lab-operator
```

The controller reads the backend's address from `SIM_URL` and has no other switch (`BACKEND_URL` in `server/.env`, or in the shell, sets it for the Compose controller: `http://telemetry-sim:4400` for the generator, `http://prod-control-plane:30410` for the operator, the kind node on the Compose network). Only one backend should emit at a time, or Grafana would show two systems under the same service names, so `lab:up` stops the other one.
