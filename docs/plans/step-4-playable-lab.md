# Step 4 — Playable lab: UI, customer view and player dashboards

Goal: someone opens the lab at `http://localhost:5173`, starts a game, and plays it end to end without touching a terminal. They see customers struggling (in the shop and in reviews), open Grafana to investigate with ordinary on-call dashboards and Explore, report a root cause, apply one of four actions, watch the system recover or not, and get a final report. Nothing on screen, in the browser bundle or in Grafana gives the answer away.

Step 4 connects the existing pieces; it adds no new simulation behaviour. Real services and k6 are step 5.

## What step 3 left that step 4 must fix

Found while reviewing step 3 (all its tests pass, and a full game plays through the API):

1. **The game view leaks answers through `symptoms`.** The controller returns each node's `symptoms` text while the player is diagnosing. Those texts are written for authors, not customers, and many name the answer or the evidence directly, for example:
   - `n-A`: "Connection-pool wait grows while payment latency remains normal."
   - `n-AA`: "Availability reads are fast and the index is in place, yet checkouts on popular SKUs queue and the pool runs hot."
   - `n-AC`: "new connections are refused ('too many clients') because 2 × 45 pooled connections exceed max_connections 60."
   - `n-CB`: "unindexed availability reads add moderate latency."

   Step 4 removes `symptoms` from the game view and adds it to the no-spoiler scan. What the player learns about an incident comes from a player-safe brief per incident and from what customers actually experience (see *Customer view*).
2. **Internal dashboards are visible to players.** Anonymous Viewers can open *Internal → Stack health* and *Internal → Simulator (authors)*. The second one is titled as a simulator and shows every metric at once. Step 1 noted that folder permissions can't be provisioned from files; step 4 sets them through the Grafana API at startup.
3. **Games overlap in the data.** Every run backfills 20 minutes of history, so a second game started soon after the first overlaps it in time. Dashboards can filter on `lab_run_id`, but Explore can't be forced to, so a player in Explore would see two sets of pods. Step 4 scopes every player dashboard to the current run and adds a one-command fresh start for real play sessions (see *Run isolation*).

The choice titles the controller returns are the tree's own wording ("Patch retained-request memory leak (safe hotfix)"). They only appear after the root cause is found, so they stay as they are.

## Definition of done

- [x] `npm run lab:up` starts everything (stack, generator, controller); `npm run dev` serves the lab; a game can be started, played through all three incidents and finished from the browser alone.
- [x] The game view no longer contains `symptoms`; the no-spoiler scan covers every node's `symptoms`, `scenario`, `evidence`, `rootCause`, `secondary`, `notes`, and every choice's `immediate`, `later` and `notes`.
- [x] The built lab bundle (`dist/`) contains none of those texts and does not include `grafana_incident_tree_v2.json` (tested on every build).
- [x] The incident panel shows a player-safe brief per incident and customer reviews generated from what customers are experiencing right now; both change as the system degrades or recovers.
- [x] The shop in the lab's browser panel slows down, fails and returns "too many requests" in line with the real request metrics of the current run, and is healthy when no game is running.
- [x] *Report issue* lists the diagnosis catalog from the controller, submits to it, and shows the verdict (root cause / real but not the root / wrong) with unlimited retries and an attempt count.
- [x] Once solved, the remediation bar shows the four real choices; *Apply action* sends one; the lab shows rollout, recovery, verification and recurrence phases with what's happening and how long is left.
- [x] The final report screen shows the health tier, the verification and recurrence issues, each incident's diagnosis record and action, and the revealed answers.
- [x] *Open Grafana* opens a new tab on the player home dashboard, scoped to the current run.
- [x] Grafana has a generic set of on-call dashboards (overview, shop-api, PostgreSQL, Kubernetes), every query scoped to the run, and none of them incident-specific. A dashboard lint test checks run scoping, data source UIDs and that only catalogue metrics are used.
- [x] Anonymous players cannot see the *Internal* folder or its dashboards.
- [x] `npm run lab:fresh` wipes all telemetry and starts a clean lab in one command.
- [x] One full game played in the browser pane along the Resilient path, with screenshots of each phase and of Grafana during incident 1 and incident 3.
- [x] `npm run build`, `npm test`, `npm run obs:smoke` and `npm run sim:smoke` pass.

## Where it fits

```
 Browser
 ├─ lab UI :5173 ── polls ──▶ game-controller :4500 ── /state, /run ──▶ telemetry-sim :4400 ──▶ OTLP ──▶ stack
 │   └─ shop iframe ─ polls ─▶ GET /game/customer ──── PromQL ───────▶ Prometheus
 └─ Grafana tab :3000 (player dashboards, Explore), opened with ?var-run=<runId>
```

## Key decisions

| Decision | Reason |
|---|---|
| **The customer view comes from Prometheus**, through a new controller endpoint `GET /game/customer`, not from the simulator's internals. | It is the same truth the player sees in Grafana, so the shop and the reviews can never disagree with the dashboards. It keeps working unchanged in step 5, when real services replace the generator. |
| **Reviews are generated from the customer view** with templates per symptom (checkout errors, slow pages, payment spinner then failure, "too many requests", charged twice), picked by thresholds and seeded per game. | Customers describe what they experience, never causes. Reviews appear and fade as conditions change, so they also tell the player whether an action helped. |
| **One brief per incident, not per node**, authored in `src/data/briefs.ts` in customer and business language (title, summary, impact, affects). | Node-specific text is exactly where the spoilers in step 3 came from. The path-specific part comes from the live customer view. |
| **Generic on-call dashboards**, the same for every incident: overview, shop-api, PostgreSQL, Kubernetes. No incident-specific dashboards. | A real team has standard dashboards. Finding the right panel and following it into Explore, logs and traces is the skill the game trains; an incident dashboard would hand it over. |
| **Dashboards are generated by a script** (`build-player-dashboards.mjs`), like the simulator dashboard, and the generated JSON is committed. | Every panel gets the same run filter, data source UIDs and conventions. The lint test checks the output. |
| **Every player query filters on the run**: Prometheus `lab_run_id="$run"`, Loki `\| lab_run_id="$run"`, Tempo `resource.lab.run_id="$run"`. The `run` variable is hidden and set from the URL the lab opens. | Dashboards never mix games, and players never see a run selector. |
| **The lab talks to the controller only**, by polling `GET /game` (every 2 s) and `GET /game/customer` (every 5 s). It imports types, never the tree or the answer-key code. | The browser only ever holds player-safe data. Polling is simple and is enough for one player. |
| **Shared API types in `src/sim/api-types.ts`** (game view, customer view, report), used by both the controller and the lab. | One definition, checked by the compiler on both sides. |
| **`src/sim/state.ts` (the localStorage fake) is retired.** The shop reads the customer view instead, and falls back to a healthy shop when no game is running or the controller is down. | Two sources of "how broken is the shop" would drift. The lab stays usable for UI work without the stack. |

## Customer view (`GET /game/customer`)

The controller runs a few PromQL queries for the current run (cached for 5 s) and returns, per route (`/api/products`, `/api/products/{id}/availability`, `/api/cart`, `/api/checkout`):

```ts
type RouteExperience = {
  route: string;
  requestsPerSec: number;
  successRatio: number;      // 2xx share
  serverErrorRatio: number;  // 5xx share
  throttledRatio: number;    // 429 share
  p50Ms: number;
  p95Ms: number;
};
type CustomerView = {
  runId: string;
  at: string;                // ISO time of the newest sample used
  routes: RouteExperience[];
  ordersPerMin: number;
  paymentFailureRatio: number;
};
```

Only metrics from the catalogue are used (`http.server.request.duration`, `shop.orders.placed`, `shop.payment.attempts`), so nothing here is more than a player could find in Grafana. The view never exposes pod names, pool sizes or anything from the simulator's `runtime`.

The shop uses it per call: latency drawn between p50 and p95 (capped at 8 s so the UI stays usable), a 5xx with `serverErrorRatio`, a 429 with `throttledRatio`. The reviews use it with thresholds, for example checkout `serverErrorRatio > 2%` → "can't complete checkout" reviews; checkout `p95 > 3 s` → "payment spinner runs forever"; `throttledRatio > 1%` → "site says too many requests".

## Lab UI flow

```
 start screen ── Start game ──▶ incident i (diagnosing)
   ├─ incident panel: brief, live reviews, Open Grafana
   ├─ investigation bar ── Report issue ──▶ report tab: catalog tree → Submit
   │      verdict shown inline; wrong / real-not-root → try again (attempts counted)
   └─ root cause found ──▶ remediation bar: four choices → Apply action
         ▶ settling ("Rolling out …", what changes)  ▶ holding (countdown, watch Grafana)
         ▶ next incident … after incident 3: verification ▶ recurrence (countdowns)
 ▶ final report: health tier, V and R issues, per-incident diagnosis and action, answers revealed
```

- The header's progress bar follows the incident number and phase.
- If the controller is unreachable, the start screen says so and shows `npm run lab:up`.
- *Report issue* uses the catalog from the game view (six categories, all causes), with a short neutral description per entry from `src/data/catalog.ts`. Descriptions are the same for every incident, so they explain terms without hinting.
- The lab never shows the tree's event names, scenario titles or node IDs; titles come from the briefs.

## Player dashboards (Grafana folder *WinterGear*)

| Dashboard | Panels (all from the catalogue) |
|---|---|
| **WinterGear overview** (home) | requests/s, 5xx and 429 ratio, p95/p99 by route, orders per minute, payment outcomes; deploy and restart annotations from `k8s-events` |
| **shop-api** | RED by route; per pod: restarts, working set vs limit, heap used vs limit, GC duration, CPU, event-loop delay; DB pool used/max, pending, wait time, timeouts; queries per request; DB operation latency; payment client latency and status; breaker state; reconciliation pending; cache hit ratio; error logs and a trace search |
| **PostgreSQL** | connections vs max, activity by state, rejected connections, lock waits and wait time, sequential vs index scans, rows scanned, CPU, statement timeouts, commits and rollbacks, index build progress; PgBouncer and Redis rows (collapsed; empty when absent); Postgres logs |
| **Kubernetes** | deployment desired vs available, pod restarts, memory working set vs limit, CPU, an events log panel |

Rules: every query filters on `$run`; data source UIDs `prometheus`, `loki`, `tempo`; time range default "last 30 minutes", refresh 10 s; no panel title, description or legend names a fault or a cause (the giveaway word list from step 2 applies); links from panels open Explore with the same filters.

The *Internal* folder is restricted to Admin by a one-shot `grafana-init` step that runs after Grafana is healthy (idempotent; uses the admin API). The lint test also checks that no player dashboard links to an internal one.

## Run isolation

- Every game is a new simulator run with its own `lab_run_id`, and every player dashboard is scoped to it.
- Explore can't be scoped. For real play sessions, `npm run lab:fresh` wipes all telemetry (`obs:reset`), starts the stack, generator and controller, and waits until they're ready (about a minute).
- Deleting old runs automatically (Prometheus and Loki delete APIs; Tempo has none) is out of scope.

## npm scripts

| Script | Does |
|---|---|
| `lab:up` | `obs:up`, `sim:up`, `game:up`, then waits for all three |
| `lab:fresh` | `obs:reset`, then `lab:up` |
| `lab:down` | stops the controller, generator and stack (keeps data) |
| `dashboards:build` | regenerates the player dashboards |

## Repository layout

```
src/sim/api-types.ts                 GameView, CustomerView, Report (shared by controller and lab)
src/game/client.ts                   fetch wrapper for the controller
src/game/useGame.ts                  polling hook: game view, customer view
src/game/reviews.ts                  customer view → reviews (pure, seeded)
src/data/briefs.ts                   one player-safe brief per incident
src/data/catalog.ts                  neutral one-line description per catalog entry
src/components/StartScreen.tsx       new
src/components/ReportScreen.tsx      new: the final report
src/components/PhaseBar.tsx          new: settling / holding / verification / recurrence
src/App.tsx, IncidentPanel, InvestigationBar, RemediationBar, ReportIssue, Header   wired to useGame
src/shop/api.ts                      reads the customer view (src/sim/state.ts removed)
server/controller/customer.ts        PromQL queries behind GET /game/customer
server/scripts/build-player-dashboards.mjs
server/scripts/grafana-init.mjs      Internal folder → Admin only
server/observability/grafana/dashboards/wintergear/*.json   generated
test/lab/                            reviews, shop sampling, bundle spoiler scan, dashboard lint
```

`src/data/incidents.ts` keeps only what is still used (investigation steps) and loses the mock incidents, reviews and options.

## Work breakdown (in order, each pushed to main when it works)

1. **Controller: player-safe view and customer view.** Drop `symptoms` from the view; extend the no-spoiler scan to all node and choice text; `src/sim/api-types.ts`; `GET /game/customer` with its PromQL queries and a test against the running stack. *(~half day)*
2. **Grafana.** `grafana-init` lockdown of *Internal*; the four player dashboards generated by script; home dashboard; annotations; dashboard lint test. *(~1–2 days)*
3. **Lab client and game flow.** `src/game/*`, start screen, header progress, phase bar, polling, controller-down handling; retire `src/sim/state.ts`. *(~1 day)*
4. **Incident screens.** Briefs, live reviews, *Open Grafana*, *Report issue* on the real catalog with verdicts, remediation with real choices, final report screen. *(~1–2 days)*
5. **Shop.** `src/shop/api.ts` on the customer view, healthy fallback. *(~half day)*
6. **Scripts, tests and docs.** `lab:*` scripts, bundle spoiler scan on every `npm run build`, README "Play the lab", CLAUDE.md layout, a full game in the browser pane with screenshots. *(~1 day)*

Items 2 and 3–5 can run in parallel once item 1 is in: one person on Grafana (item 2), the other on the lab and shop (items 3–5). They meet only at `src/sim/api-types.ts` and the run filter in the dashboard URL.

Before every push: `git pull --rebase`, `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke`. UI changes are verified in the browser pane with the `lab-dev` config, with `CONTROLLER_TIME_SCALE` lowered for quick runs.

## Decisions (all confirmed)

All five were confirmed as recommended (item 5: one person did all six items). Listed because they shape what players experience:

1. **Customer view from Prometheus** (recommended) or from the simulator's runtime.
2. **Briefs per incident** (recommended) or per node.
3. **Generic dashboards** (recommended), Explore only with no dashboards, or one dashboard per incident.
4. **Fresh start before play sessions** plus run-scoped dashboards (recommended), or automatic deletion of old runs.
5. **Who takes which items**: Grafana (item 2) vs lab and shop (items 3–5).

## Risks

- **Spoilers through the bundle or the API.** The bundle scan runs on every build; the controller's no-spoiler scan covers every text field of the tree.
- **Explore mixes games.** Documented; `lab:fresh` before real sessions.
- **Real-time pacing.** An index build takes about 1–2 minutes and a rolling deploy about a minute per pod. The phase bar says what's happening and for how long; `CONTROLLER_TIME_SCALE` keeps development fast.
- **Customer view lag.** PromQL rates over 1 minute trail reality by up to a minute; the shop and reviews react a little after the dashboards. Acceptable, and consistent with what players see in Grafana.
- **Grafana's `viewers_can_edit` is deprecated** (step 1). If a Grafana upgrade removes it, players lose Explore; the fallback in the step 1 plan applies.

## Where the build differs

Recorded while building; the plan above stays as it was written.

1. **The incident names left the game view too, not only `symptoms`.** The tree's event names ("New deployment: checkout progressively crashes") are spoilers as well, so `GET /game` returns only `incident: { number }`. Titles come from `src/data/briefs.ts`. The final report still shows the names (the game is over). The no-spoiler test now scans every node text, choice text and event name, trigger and objective.
2. **Commits.** Items 3 and 4 touch the same components and landed as one commit; the briefs and live-review calibration were finished after it. `src/sim/state.ts` was retired in item 5, not item 3, because the shop still depended on it until then.
3. **Review thresholds were calibrated on real runs.** The plan's examples (checkout 5xx > 2 %, p95 > 3 s, 429 > 1 %) only fire in incidents 2 and 3. In incident 1 the leak shows up as short stalls when a pod restarts: checkout p99 about 1 s, page p95 about 0.4 s, errors under 1 % (a request lost with its process is not recorded, by design). So `GET /game/customer` also returns `p99Ms`, and reviews have mild "sluggish" complaints (checkout p99 > 800 ms, page p95 > 250 ms) next to the severe ones. The generator was not changed. The shop itself needs no thresholds: it draws from p50 and p95 per call.
4. **Customer view caching and polling.** The controller caches the view for 5 s per run. The shop frames poll it themselves (same origin as the lab, CORS allowed) instead of receiving it from the lab, so the shop also works in its own window.
5. **`grafana-init` is a Node script run by `obs:up`** (and checked by `obs:smoke`), not a Compose one-shot. It also removes the empty *Incidents* folder that step 1 provisioned; that provider is gone.
6. **Dashboards.** The `run` variable is a hidden query variable (newest run by default, `?var-run=` overrides) rather than a constant. Links from panels to Explore are Grafana's built-in panel menu *Explore*, which carries the run filter; no custom links. Dashboards are read by Grafana at start: after `dashboards:build`, restart Grafana (`docker restart incidentlab-grafana-1`).
7. **Bundle scan.** `server/scripts/scan-bundle.mjs` runs at the end of `npm run build` and in `test/lab/bundle.test.ts` (which also plants leaks to prove it finds them, and checks that lab sources import only types from `src/sim`). It compares 8-word windows, so quoting and escaping cannot hide a copy. `rootCause` as a property name is allowed (it is the report's field); "synthetic insulation" in product copy is allowed.
8. **Tests under `test/lab/`** are typechecked by `test/lab/tsconfig.json` as part of `npm run build`.
9. **Open Grafana** opens `/d/wg-overview/wintergear-overview?var-run=<runId>`; the report tab's address follows the incident.
10. **Found on the way:** the author *Simulator* dashboard's "Database CPU" panel queried a label that does not exist (`service_name`) and was empty; fixed in its generator.

## Out of scope for step 4

Real services and k6 (step 5), alerting, multiple concurrent players, saving past games, sign-in, and any deployment beyond localhost.
