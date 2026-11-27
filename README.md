# Grafana Incident Lab

## Run

Needs Node 24 and Docker Desktop (at least 6 GB of memory for Docker).

```
npm install
npm run lab:up
npm run dev
```

Open http://localhost:5173. Grafana runs on http://localhost:3000.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | lab UI on port 5173 |
| `npm run lab:up` | starts Grafana, the telemetry stack and the generator |
| `npm run lab:fresh` | **deletes** stored telemetry and Grafana state, then starts again |
| `npm run lab:down` | stops the services, keeps data |
| `npm run build` | typecheck and production build |
| `npm test` | tests |
| `npm run obs:smoke` | checks the telemetry stack (must be running) |
| `npm run sim:smoke` | checks the generator (must be running) |
| `npm run sim:run` | starts a new run |
| `npm run dashboards:build` | regenerates the Grafana dashboards |

More in [server/README.md](server/README.md).
