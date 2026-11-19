# Grafana Incident Lab

An incident-response training game. The player is an on-call engineer for a fake online winter-sports store, **WinterGear**: they read customer symptoms, investigate in Grafana, then choose a remediation. This repo is the lab UI, not Grafana itself.

## Commands
- `npm run dev` — Vite dev server on port 5173
- `npm run build` — `tsc -b && vite build`
- `npx tsc --noEmit` — typecheck (also runs automatically after edits via a hook in `.claude/settings.json`)

Stack: React 18, TypeScript (strict, `noUnusedLocals`/`noUnusedParameters` on), Vite, lucide-react icons. No test framework yet.

## Layout
- `src/App.tsx` — top-level state: active incident, chosen remediation per incident
- `src/components/` — `Header`, `BrowserPanel` (mock browser), `IncidentPanel`, `RemediationBar`, `LabLogo`
- `src/data/incidents.ts` — mock incidents/reviews/options; to be replaced by real simulation state
- `src/styles.css` — single global stylesheet for the lab

## Planned architecture (decided, not yet built)
The fake shop is built **in this repo as a separate entry point**, shown inside `BrowserPanel` via an iframe:
- lab UI — **stays where it is** (`src/App.tsx`, `src/components/`, `src/styles.css`). Do not move it into `src/lab/` while others are working on it; revisit once branches are merged.
- `src/shop/` — shop app with its own entry (`shop.html`), hash router and CSS, so styles never collide with the lab. Built: home, catalog, product, cart, checkout, payments, orders, wishlist. Catalog data in `src/data/shop.ts`, images in `public/shop/`; cart/wishlist in `src/shop/store.ts` (localStorage, shared across tabs). Shop posts its route/title to `BrowserPanel` via postMessage (`wintergear:location`)
- `src/sim/state.ts` — shared incident state (error rate, latency per service) in localStorage + BroadcastChannel. `startIncident(id)` runs on incident change; `applyRemediation(optionId)` exists but isn't wired to the Apply button yet

The shop calls a small fake API (`/api/products`, `/api/checkout`) that reads sim state and injects errors or delay. Lab and shop communicate via `postMessage` / `BroadcastChannel`. Applying a remediation updates the sim and the shop recovers. Later the fake API can be swapped for a real backend that emits metrics to Grafana without changing shop UI.

## Conventions
- Do not copy real brand assets or Grafana's official logo; `LabLogo` is a placeholder mark.
- Keep lab CSS and shop CSS separate.
- Mock data lives in `src/data/`; don't hardcode incident content in components.
- Verify UI changes in the browser pane via the `lab-dev` config in `.claude/launch.json`.
