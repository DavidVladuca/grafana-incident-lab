# Step 5 — Preparing for all paths

Goal: make the game ready to grow from the one built path (A → A → A, `step-4-playable-lab.md`) to every route in the design, so that adding a branch is mostly writing content.
Design source: `ARCHITECTURE.md` and `grafana_incident_tree_FINAL_ARCHITECTURE.json`. Plan agreed on 2026-11-30; Stage K and its fixes done the same day.

## Size of the work

| | In the design | Built |
|---|---|---|
| Incident situations (1 + 4 + 16) | 21 | 3 (`n-root`, `n-A`, `n-AA`) |
| Actions to choose (27 different titles) | 84 | 3 |
| Different correct answers (all 16 Incident 3 situations share one) | 6 | 3 |
| Optional in-between incidents | 4 | 0 |
| System settings that actions change | 18 | — |

## Decisions

- **A wrong action never traps the player.** Once the signals stop changing they close the incident; the fault carries into the next one and lowers the score. There is no second try.
- **At closing, the game says only what is visible:** Stable, Partly stable or Still failing. It does not say whether the action was the best one; hidden costs show in later incidents and on the final page.
- **System Health Score** comes from the final system state alone (the design's remaining faults). Attempts, downtime and failed requests are shown beside it, not mixed into it.
- Scoring, **Guide** and **Help** come after the paths.

## What the simulator showed

Measured offline on 2026-11-30, in the second Stage K run (after its fixes): seed 42, each situation run for 4 minutes, then the action applied; signals over the 2 minutes ending 4 and 10 minutes later. The shares are of all requests unless they say checkouts.

| Situation | Action | After it |
|---|---|---|
| `n-root` | A Patch the leak | Healthy |
| `n-root` | B Roll back | Healthy |
| `n-root` | C Scale to 4 replicas | Healthy at 4 min; a pod had crashed again by 10 min |
| `n-root` | D Raise the memory limit | Healthy for at least 10 min |
| `n-A` | A Create the index | Healthy |
| `n-A` | B Availability cache | Healthy |
| `n-A` | C Bigger connection pool | Nearly healthy: 0.4–0.5% server errors ("too many clients") |
| `n-A` | D Rate-limit checkout | 68% of checkout requests rejected (429), 5% of all requests |
| `n-AA` | A Transaction-safe checkout | 0.3% server errors (5% of checkouts, the provider's own failures); checkout p95 still 5.6 s |
| `n-AA` | B Timeout and circuit breaker | Not better: 77% of checkouts and 41% of requests fail, mostly waiting for a connection |
| `n-AA` | C Fail over to the second provider | Healthy |
| `n-AA` | D 2 more replicas | Not better: 80% of checkouts and 47% of requests fail |

So most wrong actions look like success at first. A verdict must look at checkouts on their own: after `n-A` D the share of all requests (5%) hides that 68% of checkout requests are rejected.

Today's recovery checks (`server/game/recovery.ts`) are written for action A only; Incident 2's, for one, requires that `reservations` is no longer read in full.

## Before starting

- Agree who takes which stage: K, L, M and P are mostly in `server/`; N and O also touch the lab and the shop.
- A playtest of A → A → A by someone who does not know the answers can happen at any point.

## Stages

The audit comes first because it may change the design or the simulator; verdicts and texts should not be written before it.

### Stage K — Audit (Opus)

- [x] For all 21 situations: check that the design's symptoms and evidence can be seen in Grafana.
- [x] For all 84 actions: record what the signals do afterwards, and compare with the design's `immediate` and `later` texts.

Result: [`docs/audit/stage-k.md`](../audit/stage-k.md) lists 14 mismatches (M1–M14), all settled the same day and re-measured. Simulator fixed: M1, M5, M7, M9. Design changed: M2, M3, M4, M6, M8, M10, M11, M13, M14 (four end-node tiers follow from that); M12 needed only a note. Window means for Stage L are in `docs/audit/stage-k-measurements.json` (`npm run sim:audit` repeats the run). After the fixes, `npm run sim:audit:live` checked ten nodes in Grafana's own stores: every player-dashboard query works and the new signals show.

**Done when:** there is a list of mismatches, each marked "fix the simulator" or "change the design".

### Stage L — Health snapshot (Sonnet)

- [ ] One reading from Prometheus: share of failed checkouts, server errors, checkout delay, requests waiting, crashes, rejected requests.
- [ ] It gives the three verdicts and allows for the payment provider's own failures.

Proposed verdicts for the built situations (**not yet agreed**; settle them after Stage K):

| Situation | Stable | Partly stable | Still failing |
|---|---|---|---|
| Incident 1 | A, B, C (until its next crash), D | | |
| Incident 2 | A, B, C | D | |
| Incident 3 | A, C | | B, D |

Open, from Stage K:

- Incident 3 action B fails about as many checkouts as the wrong actions (77% against 80–87%), although the design calls it a partial fix. Proposal: accept it as Still failing, and let the final page say it was better than D.
- During a crash loop the ingress answers 503 at once, so latency panels fall to almost 0. Low latency alone must not count as healthy.

**Done when:** the 12 built actions get the agreed verdicts.

### Stage M — Closing an incident (Sonnet; Opus to review the rules first)

- [ ] One "has the change taken effect?" check per system setting, instead of conditions per incident.
- [ ] **Close incident** unlocks once the change is in effect and the signals have settled, with a maximum wait.
- [ ] The player sees the verdict, and what to watch while waiting no longer assumes action A.

Open: whether calls made too early are still possible and counted, and how long the maximum wait is. Also from Stage K: some endings depend on timing. On `n-DB`, whether the 2 GiB replicas run out of memory inside the check depends on how long the player investigated.

**Done when:** each of the 12 built actions can be closed and none gets stuck.

### Stage N — Follow the tree (Opus)

- [ ] The saved game keeps the design node it is at; the fixed path in `server/game/path.ts` goes.
- [ ] Stories, reviews, feedback and "what to watch" attach to the node (or to the shared correct answer), not to incident 1, 2 and 3.
- [ ] Every action whose destination has content can be applied; the others still say they are not available yet.

**Done when:** A → A → A plays as it does now, and adding a branch needs only content.

### Stage O — The shop follows the telemetry (Sonnet)

- [ ] The shop in the lab takes failures and delay from the health snapshot, through the game server.
- [ ] The fixed failure settings per incident in `src/sim/state.ts` go.

**Done when:** the shop behaves as Grafana shows for all 12 built actions.

### Stage P — All-paths test (Sonnet)

- [ ] An automatic check, on simulated time, that every available action applies, settles and gets a verdict, and that no route gets stuck.

**Done when:** it covers the built actions and grows with each new branch.

## Afterwards

1. Branches one at a time (Sonnet), starting with **B at Incident 1**. Open, from Stage K:
   - **Branch C** falls into a permanent crash loop in Incidents 2 and 3 (94–100% errors) whatever the player does, which hides the Incident 3 lesson: live, the convoy traces appear only in the first 4 minutes, before the crash loop. Proposal: stagger restarts in the simulator, as Kubernetes backs off a crashing pod, so the shop limps instead of dying.
   - **`n-BD` A**, the correct Incident 3 answer, stays failing because of the earlier 15 s SQL timeout and immediate retries.
2. The four optional in-between incidents.
3. System Health Score, **Guide** and **Help**. The final page must explain endings like `n-BD` A, and show the tier apart from what the player saw: Degraded endings range from 5% to 91% of checkouts failing.

## Working rules

- The model named beside a stage is a suggestion for the AI assistant doing it.
- Commit and push only when asked; `main` of this repository, and the original repository only when David says so.
- Changes under `server/` and to the shared design need no approval; mention them to Alexandru.
