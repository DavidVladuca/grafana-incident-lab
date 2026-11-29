# Grafana Incident Lab

An incident-response training game. The player is an on-call engineer for a fake online winter-sports store, **WinterGear**: they read customer symptoms, investigate in Grafana, then choose a remediation. This repo is the lab UI, not Grafana itself.

## Commands
- `npm run dev` — Vite dev server on port 5173
- `npm run build` — typechecks the lab, `server/sim` and the lab tests, then `vite build`
- `npx tsc --noEmit` — typecheck (also runs automatically after edits via a hook in `.claude/settings.json`)
- `npm test` — Vitest (`server/sim`, `test/lab`); `npm run lab:up` / `lab:down` — the services the lab needs (stack and generator); `npm run lab:fresh` — **deletes** stored telemetry, then `lab:up`; `npm run obs:*` — observability stack; `npm run sim:*` — telemetry generator (`sim:smoke` is the end-to-end check); see `server/README.md`

Stack: React 18, TypeScript (strict, `noUnusedLocals`/`noUnusedParameters` on), Vite, lucide-react icons. Tests: Vitest 3 (Vite 5 stays; Vitest 5 would need Vite 6.4+). `server/sim` is TypeScript run directly by Node 24 (erasable syntax only), typechecked by `npm run build`.

## Layout
- `src/App.tsx` — top-level state: active incident, chosen remediation per incident
- `src/components/` — `StartScreen`, `Header`, `BrowserPanel` (mock browser), `IncidentPanel`, `InvestigationBar`, `ReportIssue` (covers the workspace), `RemediationBar`, `LabLogo`
- `src/game/services.ts` — start page health checks (through the Vite proxy in `vite.config.ts`) and the Open Grafana address
- `server/scripts/build-player-dashboards.mjs` — generates the player dashboards (`npm run dashboards:build`), linted by `test/lab/dashboards.test.ts`
- `server/game/` — grades a reported problem (`POST /game/diagnosis`, mounted in the Vite server); verdicts come from the design JSON, feedback texts from `server/game/feedback/` (Incident 1 only so far); `src/game/diagnose.ts` calls it
- `src/data/incidents.ts` — mock incidents/reviews/options; to be replaced by real simulation state
- `src/data/start.ts` — start page text
- `src/data/diagnoses.ts` — the Report issue list: IDs, names and neutral descriptions, mirroring the design (checked by `test/lab/diagnoses.test.ts`)
- `src/styles.css` — single global stylesheet for the lab
- `src/shop/` — the shop, a separate entry point (`shop.html`) shown inside `BrowserPanel` via an iframe
- `src/sim/` — `contract.ts` (system state and scenario types, shared with the generator) and `state.ts` (the shop's in-browser state)
- `server/` — observability stack, telemetry generator (`server/sim`), scripts; see `server/README.md`

## Architecture
Built so far (see `docs/plans/`):
- **Lab UI** (`src/App.tsx`, `src/components/`, `src/styles.css`) — start page, incident view, investigation and remediation bars. It **stays where it is**; do not move it into `src/lab/` while others are working on it. The incident view is still mock: it always shows the first incident and **Apply action** does nothing. Reports are graded (correct / close / wrong); only a correct one moves on to repairing.
- **Shop** (`src/shop/`) — own hash router and CSS, so styles never collide with the lab. Home, catalog, product, cart, checkout, payments, orders, wishlist. Catalog data in `src/data/shop.ts`, images in `public/shop/`; cart and wishlist in `src/shop/store.ts` (localStorage, shared across tabs). It posts its route and title to `BrowserPanel` via postMessage (`wintergear:location`). Its failures come from `src/sim/state.ts` (localStorage and BroadcastChannel) through the fake API in `src/shop/api.ts`, not from the generator.
- **Telemetry** — `telemetry-sim` (:4400) sends metrics, logs and traces through the OTel Collector to Prometheus, Loki and Tempo. Grafana (:3000) shows four player dashboards; the *Internal* folder is Admin-only.
- **Lab to services** — the lab calls only the two health endpoints (start page, and the run ID for **Open Grafana**). It must never call the generator's other endpoints: they contain the answers.

Not built yet: game logic (applying actions, the incident timeline, diagnosis checks past Incident 1), and a shop and reviews that follow the generator's run.

For a more detailed overview of the project architecture, incident progression,
decision paths, intermediary nodes, and persistent consequences, consult
`ARCHITECTURE.md` when working on incident-related functionality or making
architectural changes.

## Git workflow (hard rules)
Two-person team, no PRs. These rules are not optional:
- **Commit and push straight to `main`.** Do not create PRs or feature branches. A branch is allowed only for a throwaway experiment, and only when asked.
- **Always pull before pushing:** `git pull --rebase` (each machine has `git config pull.rebase true`). Never push without pulling first, and never create merge commits on `main`.
- **Never force-push `main`**, and never rewrite pushed history.
- **Check before every push:** `npm run build` must pass. For changes under `server/`, `npm run obs:smoke` must also pass once it exists.
- Small commits, pushed at least daily.
- Only commit or push when the user asks.
- **Stay in your own area.** The backend/observability side owns `server/`; the game side owns the lab UI (`src/App.tsx`, `src/components/`, `src/data/`).
- **Shared contracts** — `src/sim/contract.ts`, `docs/telemetry-conventions.md` and `grafana_incident_tree_FINAL_ARCHITECTURE.json` (the design source of truth): tell the other person before changing them.
- **Never commit secrets.** `.env` files stay local; commit `.env.example` instead. In `.claude/`, only `launch.json` and `settings.json` are shared; personal settings go in `.claude/settings.local.json` (ignored).

## Plans
- `docs/plans/step-1-observability.md` — Docker Compose stack (Grafana, Prometheus, Loki, Tempo, OTel Collector), telemetry conventions, work breakdown.
- `docs/plans/step-2-synthetic-generator.md` — `telemetry-sim`: SystemState + Scenario → causal model → OTLP metrics, logs and traces; control API; telemetry catalogue; evidence tests.

## Conventions
- Do not copy real brand assets or Grafana's official logo; `LabLogo` is a placeholder mark.
- Keep lab CSS and shop CSS separate.
- Mock data lives in `src/data/`; don't hardcode incident content in components.
- Verify UI changes in the browser pane via the `lab-dev` config in `.claude/launch.json`.
