# Step 4 — Playable path A → A → A

Goal: one complete game. A player starts, finds and repairs three incidents, confirms each recovery in Grafana, and reads a result at the end.
Design source: `ARCHITECTURE.md` and `grafana_incident_tree_FINAL_ARCHITECTURE.json`. Plan agreed on 2026-11-29.

| Incident | Correct diagnosis | Action A | Leads to |
|---|---|---|---|
| 1 (`n-root`) | `application.memory_leak` | Patch the retained-request memory leak | `n-A` |
| 2 (`n-A`) | `database.missing_index` | Create the missing composite index | `n-AA` |
| 3 (`n-AA`) | `application.payment_in_transaction` | Enable the transaction-safe checkout flag | `n-AAA` |

## Decision: the player judges the recovery

The game stays live. The countdown after an action goes away: the player watches Grafana and presses **Mark as resolved**, and the game checks the real metrics.

- **Not recovered yet:** the game says which signal is still unsettled, counts an early call, and the player keeps looking. The button then pauses for 15 s, and at most one early call is counted in that time.
- **Recovered:** the game confirms which signals prove it, and the next incident opens.
- **Metrics cannot be read:** the game says so and counts nothing.

There is no "a month later". The graphs are continuous, so between incidents a short neutral card is enough.

## Done

- [x] **Playtest** of the path on the simulator.
- [x] **Reliable incidents:** steady traffic, slower unindexed query, 3-minute head start.
- [x] **Game server:** phases, reports, actions, saved game.
- [x] **Lab connected:** start, Incident 1 story, grading, four actions.
- [x] **Action and Continue:** a timed verification, then Incident 2. Layout fits narrow windows.

## Stage 5 — Mark as resolved

- [x] Game server reads Prometheus (`PROMETHEUS_PORT`) and decides whether the open incident has recovered. Each condition must hold for 30 s:

  | Incident | Recovered when |
  |---|---|
  | 1 | Only the new version serves requests and none of its pods has been restarted. Replaced pods linger in graphs for a few minutes, so this looks at current traffic, not at which series exist |
  | 2 | At most 2 requests wait for a database connection, checkout p95 is under 0.4 s, and the reservations table is no longer read in full |
  | 3 | The server error share is under 1% and at most 2 sessions are idle in a transaction. Checkout stays slow because the provider does |

- [x] **Mark as resolved** replaces the countdown and **Continue**; early calls are saved.
- [x] Transition cards that name no cause or trigger: "The winter sale begins" (to 2), "The sale goes on" (to 3). Shown under **Continue**.
- [x] Shop: Incident 1 shows occasional checkout stalls instead of failing most orders, and recovers when the metrics do.
- [x] Tests with fake metrics, including each condition just before and after it holds.
- [x] Actions that do nothing yet say "This action isn’t available yet. Try another."

**Done when:** in a live game an early press is refused, a press after recovery opens Incident 2, and each of the three conditions has been seen to come true on live data.
**Met on 2026-11-29:** the incidents recovered 60 s, 106 s and 60 s after their action, and stayed recovered for the following minute.

## Stage 6 — Incident 2: flash sale, missing index

- [x] Story, reviews, action descriptions, recovery text.
- [x] Feedback for every diagnosis. Correct: `database.missing_index`. Close: `database.pool_wait`, `database.query_saturation`, `traffic.spike`.
- [x] Check every feedback claim against live telemetry (metrics and logs; no claim rests on traces).
- [x] Shop: slow checkout with some errors, browsing mostly fine.
- [x] Update the design's expected figures and browsing description: `symptoms` and `evidence` of `n-A` (Alexandru agreed). `simulationParameters` left alone: they feed the reference scoring, and assume 15 → 75 checkouts/s where the simulator runs 20 → 100.

**Done when:** a live game goes from the Incident 2 story through the index action to Incident 3.
**Met on 2026-11-29** in one live game played in the browser.

## Stage 7 — Incident 3: payment slowdown

- [x] Story, reviews, action descriptions, recovery text.
- [x] Feedback for every diagnosis. Correct: `application.payment_in_transaction`. Close: `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `payment.nonidempotent_retry`.
- [x] Point the evidence at traces and idle-in-transaction sessions; the lock-waits panel barely moves.
- [x] Recovery text explains that errors fall while checkout stays slow.
- [x] Shop: failures across the shop, then working but slow payments.
- [x] Update the design's description to match: `symptoms` of `n-AA`, `evidence` of `n-AA` and `n-BA` (they share it). The scoring rules keep 8% provider errors; the simulator shows about 5%. Other Incident 3 nodes still speak of lock-wait connections climbing; revisit them with their branches.

**Done when:** a live game can be played from Start through the third action.
**Met on 2026-11-29** in one live game, finished in 15 minutes with recoveries 106 s, 135 s and 110 s after each action (the times include waiting before the call).

## Stage 8 — End screen

- [x] The saved game keeps when each incident opened.
- [x] Per incident: cause, reports in order, first-try success, close causes found, action, time to the correct report and to the confirmed recovery, early calls, failed requests while it was open.
- [x] Remaining risks and rating of the final state (`n-AAA`) from the design, marked as not simulated, and the provider still being slow. No single score.
- [x] **Review in Grafana** and **Play again**.

**Done when:** finishing shows the result, and a second game starts cleanly.
**Met on 2026-11-29:** a live game ended with times, early calls and failed requests matching the game as played; the result survived a reload; **Play again** started a clean second game.

## Stage 9 — dropped on 2026-11-29

Still open of what it would have covered: the **Guide** and **Help** buttons do nothing; nobody who does not know the answers has played the game; only this computer has run it.

# Fixes after the path (agreed 2026-11-30)

The game is not to become harder. **Guide** and **Help** come later; empty panels stay, because feedback uses them to rule out causes; the shop stays imitated.

## Stage A — Small lab and text fixes

- [x] Investigation steps are a plain checklist, with no step stuck highlighted.
- [x] The end screen says that connections dropped in a crash are not counted as failed requests.
- [x] Incident 1, **Missing composite index** report: admit the slow queries in the log, and say the database copes with them at this traffic.

**Done when:** tests pass and the screens look right.
**Met on 2026-11-30.**

## Stage B — Graphs and clues

- [x] Index build progress ends at 100%.
- [x] The shop-api log panel shows warnings as well as errors; Incident 1's feedback mentions the garbage collection warnings.

**Done when:** tests and smoke checks pass, and both show correctly in Grafana.
**Met on 2026-11-30:** progress ends at 100%. The warnings were checked in the stored logs of a live game (22 garbage collection warnings, the first about 90 s before the first kill); the panel itself did not screenshot.

## Stage C — Incident 2 evidence

- [x] **Database time by query** panel on the shop-api dashboard.
- [x] Incident 2's correct and close feedback and its recovery checks point to it.
- [x] Every changed claim checked on live data, including the drop after the repair.

**Done when:** in a live game the stock lookup clearly stands out during the sale and falls after the index. If it still feels weak, discuss slowing the query itself, which means retuning all three incidents.
**Met on 2026-11-30:** the lookup took 23 s of database time per second against 1.4 s for all other queries together, and 1.1 s a minute after the recovery. It already stands out in Incident 1 (4.5 s against 0.2 s), which that incident's Missing index feedback covers.

## Stage D — Verify and close

- [x] One full live game covering the changes.
- [x] Set the project up from a fresh copy, without deleting stored telemetry unless agreed.
- [x] `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke`; docs.

**Met on 2026-11-30.** The fresh copy (own stack, no stored data, existing volumes untouched) installed, built, started and passed both smoke checks; its dev server was not started. On a computer short of free memory, long simulator tests passed their three-minute limit and `sim:smoke` timed out once; all 187 tests then passed with `npx vitest run --maxWorkers=2`, and `sim:smoke` passed on a second run. The slowest test now has a ten-minute limit.

# Fixes after a quick game (agreed 2026-11-30)

A game played by someone who knew the answers showed two faults: 21 early calls on one incident from repeated clicks, and a first incident repaired before any pod had crashed.

## Stage E — Mark as resolved

- [x] After "Not resolved yet" the button pauses for 15 s and counts down.
- [x] The game counts at most one early call per incident in that time; a call during it still resolves a recovered incident.

**Met on 2026-11-30** in the app: four quick clicks counted as one early call, the button counted down, and a click after the pause counted again.

## Stage F — Incident 1 head start

- [x] The first problem is 6 minutes old when a game starts (was 3): both pods have run out of memory once, and the warnings are in the logs.

**Met on 2026-11-30:** a live game opened with both crashes (56 s and 20 s before the start) and 21 memory warnings behind it.

## Stage G — Verify

- [x] Build, tests and both smoke checks; one full live game.

**Met on 2026-11-30:** build, 189 tests and both smoke checks passed. The first live game was spoiled by the computer sleeping for about 100 minutes during Incident 2; a second, uninterrupted one recovered 100 s, 100 s and 60 s after the repairs, and the stock lookup stood out in Incident 2 as before (23.2 s of database time per second against 1.4). Incident 2 failed 2.5% of its requests, against 1.5% and 2.0% in earlier games; not looked into.

# Lab bar changes (agreed 2026-11-30)

Reporting stays open at any time, and there is no Pause button.

## Stage H — Stage colours

- [x] Investigation orange (as before), Repairing blue, Verifying purple, Resolved green: the dot and the stage button.

## Stage I — "Not resolved yet" popup

- [x] The reasons appear in a popup above **Mark as resolved** (above the whole bar when it is stacked), and the bar keeps its height.
- [x] It stays until closed (✕ or Escape), the next check or the recovery; **Not resolved yet · Why?** reopens it. It does not time out: the player goes to Grafana to check the reasons.
- [x] The paused button counts down, with a bar that fills along it.

## Stage J — Verify

- [x] Build and tests; all four stages and the popup at a wide and a narrow window.

**Met on 2026-11-30:** build and 189 tests passed. The stages and the popup were checked in a separate browser tab with stand-in game data, so that a game in progress was left as it was; no new live game was played with these changes.

## Not in this step

Actions B, C and D and their branches, intermediaries, scoring, the recurrence run, shuffled order, the Guide and Help buttons.

## Player dashboards

Generic on-call dashboards, the same for every incident; every query is scoped to the run (`$run`); only catalogue metrics; no title, description or legend names a fault, a cause or an action (`server/scripts/build-player-dashboards.mjs`).

## Working rules

- Commit and push only when asked; `main` of this repository, and the original repository only when David says so.
- Tell Alexandru about changes under `server/` and to the shared design before they are pushed.
