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

- **Not recovered yet:** the game says which signal is still unsettled, counts an early call, and the player keeps looking.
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

- [ ] What was found and done in each incident, wrong and close reports, early calls, time to recover.
- [ ] Remaining risks of `n-AAA` (no payment timeout or breaker, immediate client retries) and the provider still being slow.
- [ ] **Play again**.

**Done when:** finishing shows the result, and a second game starts cleanly.

## Stage 9 — Finish

- [x] Incident 3 evidence was hard to find: **Slow or failed requests** holds hardly any successful request while most fail. Added **Slow successful requests (over 3 s)** to the shop-api dashboard (2026-11-29); in the stored game it lists exactly the 8 slow checkouts, and the Incident 3 feedback points to it.
- [ ] Misleading signals: index build progress stays at 98%; unindexed-query logs already appear during Incident 1. Fix or explain (generator and dashboards: agree with Alexandru).
- [ ] Full live playthrough in a wide and a narrow window.
- [ ] Blind playthrough by someone who does not know the answers; fix what stops them.
- [ ] `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke`; update `CLAUDE.md` and the READMEs.

**Done when:** a new player finishes without help.

## Not in this step

Actions B, C and D and their branches, intermediaries, scoring, the recurrence run, shuffled order, the Guide and Help buttons.

## Player dashboards

Generic on-call dashboards, the same for every incident; every query is scoped to the run (`$run`); only catalogue metrics; no title, description or legend names a fault, a cause or an action (`server/scripts/build-player-dashboards.mjs`).

## Working rules

- Commit and push only when asked; `main` of this repository, and the original repository only when David says so.
- Tell Alexandru about changes under `server/` and to the shared design before they are pushed.
