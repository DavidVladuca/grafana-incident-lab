# grafana-play-lab

An incident-response training game. You are the on-call engineer for **WinterGear**, an online shop for winter sports gear. Three incidents hit the shop; you investigate in Grafana, report the root cause, choose a remediation and watch the system recover or not. Plans: `docs/plans/`, contributor notes: `CLAUDE.md`, backend details: `server/README.md`.

## Play the lab

Needs Node 24 and Docker Desktop (about 6 GB of memory for Docker).

```
npm install
npm run lab:up       # (add `-- --backend real` for the real system on a local Kubernetes cluster, see server/README.md) the stack (Grafana, Prometheus, Loki, Tempo), the telemetry generator and the game controller; waits until all are ready (about a minute)
npm run dev          # the lab UI on http://localhost:5173
```

Open http://localhost:5173 and press **Start game**. A full game takes about 25 minutes at normal speed.

1. **Read the symptoms.** The incident panel gives a short brief and live customer reviews; the shop in the browser panel is the real thing customers use, and it slows down, fails and says "too many requests" in line with the real request metrics.
2. **Investigate in Grafana.** *Open Grafana* opens the on-call dashboards (overview, shop-api, PostgreSQL, Kubernetes) scoped to your game. Explore, logs and traces work too. Nothing in the dashboards names the problem.
3. **Report the issue.** *Report issue* opens the diagnosis list. Submit as often as you like: the verdict says whether it is the root cause, real but not the root, or not supported by the telemetry.
4. **Repair.** Once the root cause is found, pick one of four actions and press *Apply action*. The phase bar shows the rollout, the recovery and, after the third incident, the verification and recurrence runs.
5. **Read the final report:** health tier, what is left, your diagnoses and the answers.

**Before a real session run `npm run lab:fresh`.** It wipes all telemetry and starts clean. Explore cannot be limited to one game, so without it a second game shows the first game's pods next to its own. The dashboards are always scoped to the current game.

| Command | Does |
|---|---|
| `npm run lab:up` | starts the stack, the generator and the controller and waits for them |
| `npm run lab:fresh` | wipes all telemetry, then `lab:up` |
| `npm run lab:down` | stops everything (keeps data) |
| `npm run dev` | the lab UI (port 5173) |
| `npm run build`, `npm test` | typecheck and bundle spoiler scan, tests |
| `npm run dashboards:build` | regenerates the player dashboards |

For quick development games set `CONTROLLER_TIME_SCALE=0.1` in `server/.env` and restart the controller (`npm run game:up`): the waits after a fix, the verification and the recurrence shrink to a tenth. The controller needs the lab services; without them the start screen says so and shows `npm run lab:up`.

**If something does not work:** the start screen says "The game controller is not running" → `npm run lab:up`. Docker is not running → start Docker Desktop. Grafana shows old data → `npm run lab:fresh`. More in `server/README.md`.
