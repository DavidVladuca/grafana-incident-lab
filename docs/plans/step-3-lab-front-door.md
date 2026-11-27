# Step 3 — Start page, Open Grafana, Report issue, then path A → A → A

Goal: make the lab's shell work before any incident logic is connected, then connect one full path.
Design source: `ARCHITECTURE.md` and `grafana_incident_tree_FINAL_ARCHITECTURE.json`.

Reference code from before the rollback is at commit `38f502b` (read a file with `git show 38f502b:<path>`).
Reuse it where it helps. It was built against the old design and a game controller that no longer exists, so copy pieces, not whole commits.

## Stage 1 — Start page

A first screen with the title, a short story, the three player steps, a connection check and **Start**.

- [x] Rebuild `StartScreen` from `38f502b`, with its styles and `public/lab-logo.png` if it is no longer there.
- [x] Check two services instead of the old controller: Grafana (`:3000/api/health`) and the generator (`:4400/health`), through a Vite dev proxy so the browser is not blocked by cross-origin rules. Never call the generator's `/state`: it contains the answers.
- [x] Show each service as connecting, ready or not running. When one is down, show the command to start it and retry automatically.
- [x] Add `npm run lab:up` / `lab:down` again (observability stack, then generator; a trimmed `server/scripts/lab.mjs`). *Backend area.*
- [x] **Start** opens the current incident view. Drop the old text about game length.

**Done when:** with services off the page says what to run; after `lab:up` it turns ready without a reload; **Start** opens the lab.

## Stage 2 — Open Grafana

The button opens a player dashboard in a new tab, showing the current run.

- [x] Restore the player dashboards and their builder (`server/scripts/build-player-dashboards.mjs`, `dashboards/wintergear/`, provisioning, home dashboard setting, `dashboards:build`). *Backend area.*
- [x] Start with **Overview** and check every panel has data. Then check shop-api, PostgreSQL and Kubernetes against the current metric catalogue.
- [x] Restore `server/scripts/grafana-init.mjs` so anonymous players cannot see the **Internal** folder. Today they can, including the Simulator dashboard. *Backend area.*
- [x] Wire the button: read `runId` from the generator's `/health` and open Grafana with `?var-run=<runId>`.
- [x] Restore the dashboard lint test and add `test/lab` to `vitest.config.ts`.

**Done when:** the button opens a dashboard with live data for the current run, logs and traces open from Explore, and a signed-out player cannot open Internal dashboards.

## Stage 3 — Report issue page

One larger page, identical in every stage and incident.

- [ ] List all 30 entries of `designMeta.diagnosisDefinitions` in their 6 categories. This covers every authored path, including intermediaries.
- [ ] Put only ID, category, label and a neutral description in `src/data/`. The UI must not import the design JSON, which holds the answers. Descriptions for all 30 labels exist in `38f502b:src/data/catalog.ts`.
- [ ] Give the page the whole workspace (browser panel and incident panel), with a close button back to the shop. Lay categories out in columns, with search and a fixed footer holding the selection and **Submit**.
- [ ] Remove incident-specific text from the page. Clear the selection when the incident changes.
- [ ] Leave room for the three verdicts (correct, close, wrong); until stage 4 any submission is accepted, as today.
- [ ] Add a test: the list matches the design's IDs and labels, and the bundle contains no answer keys.

**Done when:** all 30 entries are selectable, the page is usable at 1280×720 and wider, and it looks the same whatever the incident.

## Stage 4 — Connect path A → A → A (plan in detail after stage 3)

| Incident | Correct diagnosis | Action A | Leads to |
|---|---|---|---|
| 1 (`n-root`) | `application.memory_leak` | Patch the retained-request memory leak | `n-A` |
| 2 (`n-A`) | `database.missing_index` | Create the missing composite index | `n-AA` |
| 3 (`n-AA`) | `application.payment_in_transaction` | Enable the transaction-safe checkout flag | `n-AAA` |

Outline: decide where the game logic runs (a controller, as before, is the safer choice because it keeps answers out of the browser); incident texts; diagnosis verdicts; **Apply action** changes the generator's state and scenario; shop and reviews follow the same run; a simple end screen.

## Not in this step

Other paths, intermediaries, scoring, verification and recurrence runs, the real backend.

## To agree with Alexandru

Stages 1 and 2 change `server/`. Agree who does those items, and confirm that restoring the dashboards and the Internal lockdown is fine, since both were removed in the rollback.
