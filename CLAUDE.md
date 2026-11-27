# Grafana Incident Lab

An incident-response training game. The player is an on-call engineer for a fake online winter-sports store, **WinterGear**: they read customer symptoms, investigate in Grafana, then choose a remediation. This repo is the lab UI, not Grafana itself.

## Commands
- `npm run dev` — Vite dev server on port 5173
- `npm run build` — `tsc -b && vite build`
- `npx tsc --noEmit` — typecheck (also runs automatically after edits via a hook in `.claude/settings.json`)
- `npm test` — Vitest (mostly `server/sim`); `npm run lab:up` / `lab:down` — the services the lab needs (stack and generator); `npm run obs:*` — observability stack; `npm run sim:*` — telemetry generator (`sim:smoke` is the end-to-end check); see `server/README.md`

Stack: React 18, TypeScript (strict, `noUnusedLocals`/`noUnusedParameters` on), Vite, lucide-react icons. Tests: Vitest 3 (Vite 5 stays; Vitest 5 would need Vite 6.4+). `server/sim` is TypeScript run directly by Node 24 (erasable syntax only), typechecked by `npm run build`.

## Layout
- `src/App.tsx` — top-level state: active incident, chosen remediation per incident
- `src/components/` — `StartScreen`, `Header`, `BrowserPanel` (mock browser), `IncidentPanel`, `RemediationBar`, `LabLogo`
- `src/game/services.ts` — start page health checks, through the Vite proxy in `vite.config.ts`
- `src/data/incidents.ts` — mock incidents/reviews/options; to be replaced by real simulation state
- `src/data/start.ts` — start page text
- `src/styles.css` — single global stylesheet for the lab

## Planned architecture (decided, not yet built)
The fake shop is built **in this repo as a separate entry point**, shown inside `BrowserPanel` via an iframe:
- lab UI — **stays where it is** (`src/App.tsx`, `src/components/`, `src/styles.css`). Do not move it into `src/lab/` while others are working on it; revisit once branches are merged.
- `src/shop/` — shop app with its own entry (`shop.html`), hash router and CSS, so styles never collide with the lab. Built: home, catalog, product, cart, checkout, payments, orders, wishlist. Catalog data in `src/data/shop.ts`, images in `public/shop/`; cart/wishlist in `src/shop/store.ts` (localStorage, shared across tabs). Shop posts its route/title to `BrowserPanel` via postMessage (`wintergear:location`)
- `src/sim/state.ts` — shared incident state (error rate, latency per service) in localStorage + BroadcastChannel. `startIncident(id)` runs on incident change; `applyRemediation(optionId)` exists but isn't wired to the Apply button yet

The shop calls a small fake API (`/api/products`, `/api/checkout`) that reads sim state and injects errors or delay. Lab and shop communicate via `postMessage` / `BroadcastChannel`. Applying a remediation updates the sim and the shop recovers. Later the fake API can be swapped for a real backend that emits metrics to Grafana without changing shop UI.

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
