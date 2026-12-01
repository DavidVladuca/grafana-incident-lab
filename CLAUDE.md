# Grafana Incident Lab

An incident-response training game. The player is an on-call engineer for a fake online winter-sports store, **WinterGear**: they read customer symptoms, investigate in Grafana, then choose a remediation. This repo is the lab UI, not Grafana itself.

## Commands
- `npm run dev` — Vite dev server on port 5173
- `npm run build` — typechecks the lab, `server/sim` and the lab tests, then `vite build`
- `npx tsc --noEmit` — typecheck (also runs automatically after edits via a hook in `.claude/settings.json`)
- `npm test` — Vitest (`server/sim`, `test/lab`); `npm run test:paths` — every route of the game on simulated time, no lab services needed (about 15 minutes; run it after changing the simulator, the game server or a branch); `npm run lab:up` / `lab:down` — the services the lab needs (stack and generator); `npm run lab:fresh` — **deletes** stored telemetry, then `lab:up`; `npm run obs:*` — observability stack; `npm run sim:*` — telemetry generator (`sim:smoke` is the end-to-end check); see `server/README.md`

Stack: React 18, TypeScript (strict, `noUnusedLocals`/`noUnusedParameters` on), Vite, lucide-react icons. Tests: Vitest 3 (Vite 5 stays; Vitest 5 would need Vite 6.4+). `server/sim` is TypeScript run directly by Node 24 (erasable syntax only), typechecked by `npm run build`.

## Layout
- `src/App.tsx` — shows the start page or the game the server reports; holds only what is on screen (open report, picked action)
- `src/components/` — `StartScreen`, `Header`, `BrowserPanel` (mock browser), `IncidentPanel`, `InvestigationBar`, `ReportIssue` (covers the workspace), `RemediationBar` (choose and apply an action), `RecoveryBar` (what to watch, **Close incident** or **Skip ahead**, the verdict, then Continue), `TimeSkip` (the wait while a new run is written), `EndScreen` (the result of a finished game), `LabLogo`
- `src/game/services.ts` — start page health checks (through the Vite proxy in `vite.config.ts`) and the Open Grafana address
- `server/scripts/build-player-dashboards.mjs` — generates the player dashboards (`npm run dashboards:build`), linted by `test/lab/dashboards.test.ts`
- `server/game/` — the game server, mounted in the Vite server under `/game` (routes listed in `plugin.ts`): `engine.ts` runs the game, `path.ts` where a game can be (design nodes, from `n-root`) and what each incident number decides (`STAGES`), `content.ts` the stories by design node (reviews, action descriptions and order), the watch text per system setting, and `playable` (a repair can be applied once the node it leads to has content), `effects.ts` one check per setting that a change has taken effect, `closing.ts` when an incident can be closed, `history.ts` the histories of the runs a game is made of, `health.ts` the health reading, of one moment or of the 15 minutes after a repair, and its verdict (Stable / Partly stable / Still failing), `expected.ts` the verdict of each repair; both stores are read through `metrics.ts` (Prometheus, and Loki for the Kubernetes events); `npm run sim:verdicts` checks closing on the running stack, `grade.ts` grades reports (verdicts from the design JSON, texts from `server/game/feedback/<node>.ts`, shaped by `texts.ts`), `debrief.ts` builds the result of a finished game, `simulator.ts` drives the generator. The game in progress is saved in `server/game/.state.json` (ignored by git)
- `src/game/` also holds the lab's side of the game: types shared with the server (`session.ts`), requests (`api.ts`, `diagnose.ts`) and `useGame.ts`, which polls the game
- `src/data/investigation.ts` — the investigation steps of the bottom bar
- `src/data/start.ts` — start page text
- `src/data/diagnoses.ts` — the Report issue list: IDs, names and neutral descriptions, mirroring the design (checked by `test/lab/diagnoses.test.ts`)
- `src/styles.css` — single global stylesheet for the lab
- `src/shop/` — the shop, a separate entry point (`shop.html`) shown inside `BrowserPanel` via an iframe
- `src/sim/` — `contract.ts` (system state and scenario types, shared with the generator) and `state.ts` (how the shop's requests fare now, passed from the lab to the shop)
- `server/` — observability stack, telemetry generator (`server/sim`), scripts; see `server/README.md`

## Architecture
Built so far (see `docs/plans/`):
- **Lab UI** (`src/App.tsx`, `src/components/`, `src/styles.css`) — start page, incident view, investigation and remediation bars. It **stays where it is**; do not move it into `src/lab/` while others are working on it. It follows the game server, so a reload keeps the player's place; a correct report shows the incident's four actions, and after an action the player either watches Grafana and presses **Close incident**, or presses **Skip ahead 15 min**; an action whose next incident has no content yet only says it is not available yet.
- **Shop** (`src/shop/`) — own hash router and CSS, so styles never collide with the lab. Home, catalog, product, cart, checkout, payments, orders, wishlist. Catalog data in `src/data/shop.ts`, images in `public/shop/`; cart and wishlist in `src/shop/store.ts` (localStorage, shared across tabs). It posts its route and title to `BrowserPanel` via postMessage (`wintergear:location`). Its requests take as long and fail as often as the live run's endpoints: the game server reads that from Prometheus (`server/game/shop.ts`, shared by all tabs), the lab passes it on through `src/sim/state.ts` (localStorage), and the fake API in `src/shop/api.ts` draws each request from it (`src/shop/traffic.ts`).
- **Telemetry** — `telemetry-sim` (:4400) sends metrics, logs and traces through the OTel Collector to Prometheus, Loki and Tempo. Grafana (:3000) shows four player dashboards; the *Internal* folder is Admin-only.
- **Game server** (`server/game`) — per incident: investigating → (correct report) choosing → (repair) recovering → (**Close incident**: the change is in effect and the signals have settled, or 7 minutes have passed; or **Skip ahead**: a new run whose history holds the repair 15 minutes back) closed → (continue: a new run with the next incident 6 minutes old) next incident. The verdict covers the 15 minutes after the repair, however and whenever the incident is closed: it comes from `server/game/expected.ts` (held to the telemetry by `npm run test:paths`), and a live close made before those 15 minutes have passed writes them as a skip does. The shop and the later reviews recover when that verdict is Stable. Rules: `docs/plans/step-5-all-paths.md`, Stages M and V. A call that comes too early is counted, at most once per 15 s, and the lab pauses the button that long. The game follows the design tree: each repair leads to the node its choice targets, once that node has its content (a story in `content.ts`, feedback in `feedback/` and its verdicts in `expected.ts`, or an assessment for the nodes a game ends at). Built so far: A → A, then any of the four actions of Incident 3. Adding a branch means adding that content. A new game is a run with a fixed seed whose first problem is 6 minutes old, so both pods have already crashed once; every later run of the game derives its seed from that one. `GET /game` shows only what the player may know: no node IDs, and repairs only after the correct report.
- **Lab to services** — the browser calls only the two health endpoints (start page) and the game server. The player dashboards pick the live run themselves, so **Open Grafana** needs no run ID. It must never call the generator's other endpoints: they contain the answers.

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
- `docs/plans/step-3-lab-front-door.md` — start page, Open Grafana, Report issue.
- `docs/plans/step-4-playable-lab.md` — path A → A → A, with the player judging each recovery (built).
- `docs/plans/step-5-all-paths.md` — the current plan: prepare for all paths (stages K to P done; next the branches, starting with B at Incident 1).

## Conventions
- Do not copy real brand assets or Grafana's official logo; `LabLogo` is a placeholder mark.
- Keep lab CSS and shop CSS separate.
- Fixed lab text lives in `src/data/`, incident content in `server/game/content.ts` (so the browser only gets the open incident); don't hardcode either in components.
- Verify UI changes in the browser pane via the `lab-dev` config in `.claude/launch.json`.
