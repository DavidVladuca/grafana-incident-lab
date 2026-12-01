# Step 5 — Preparing for all paths

Goal: make the game ready to grow from the one built path (A → A → A, `step-4-playable-lab.md`) to every route in the design, so that adding a branch is mostly writing content.
Design source: `ARCHITECTURE.md` and `grafana_incident_tree_FINAL_ARCHITECTURE.json`. Plan agreed on 2026-11-30; Stage K and its fixes done the same day; Stages L and M on 2026-12-01, when the time skip (Stage S) was added before N.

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
- **Two ways to close an incident** (2026-12-01): watch the repair live and press **Close incident** once it has settled (1 minute steady), or **Skip ahead 15 minutes** at any time. Moving to the next incident always skips ahead ("a week later"). Skipping is not penalised.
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

- [x] One reading from Prometheus: share of failed checkouts, server errors, checkout delay, requests waiting, crashes, rejected requests.
- [x] It gives the three verdicts and allows for the payment provider's own failures.

Verdicts for the built situations (agreed on 2026-12-01):

| Situation | Stable | Partly stable | Still failing |
|---|---|---|---|
| Incident 1 | A, B, C (until its next crash), D | | |
| Incident 2 | A, B, C | D | |
| Incident 3 | A, C | | B, D |

Result: `server/game/health.ts` reads the last 60 seconds of a run and judges it (nothing in the game uses it yet). `npm run sim:verdicts` applied all 12 repairs on the running stack, and every one got its agreed verdict 5 minutes after the repair; `test/lab/health.test.ts` holds the limits to the Stage K measurements.

| Verdict | When |
|---|---|
| Still failing | At least 20% failing; or at least 2% failing while checkout is slow |
| Partly stable | At least 5% failing, or at least 5% of checkouts rejected, or checkout slow |
| Stable | Otherwise |

- **Failing** is the larger of two shares: checkouts that end in a server error, and server errors among all requests. Declined cards and the provider's own errors (`payment_error`) are left out; the shop's payment time-outs count.
- **Slow** means checkout p95 is more than 1 second above the payment call's p95, so a slow provider does not count.
- No checkouts, or no data, gives no verdict.
- Restarts and ready pods are read but do not decide: a crash loop already shows as server errors.
- Rejections alone never read as Still failing. A later branch that rejects nearly everything with nothing else wrong would need this settled.
- Incident 3 action B reads Still failing, like D, although the design calls it a partial fix.

**Done when:** the 12 built actions get the agreed verdicts. Done on 2026-12-01.

### Stage M — Closing an incident (Sonnet; Opus to review the rules first)

- [x] One "has the change taken effect?" check per system setting, instead of conditions per incident.
- [x] **Close incident** unlocks once the change is in effect and the signals have settled, with a maximum wait.
- [x] The player sees the verdict, and what to watch while waiting no longer assumes action A.

Result (2026-12-01): `server/game/effects.ts` and `closing.ts` replace `recovery.ts`; the button asks the game server, which answers *not ready* until it can close. `npm run sim:verdicts` closed all 12 repairs on the running stack, each settled with its agreed verdict **2.5 to 4.8 minutes** after the repair with the first 2-minute settle, and **1.5 to 3.0 minutes** with the 1-minute settle (rechecked the same day), and the built path was played through in the browser to the end screen.

- The simulator now emits a Kubernetes event when a restart schedule is created or removed (`CronJobScheduled`, `CronJobDeleted`), because nothing else showed that change.
- After the longest wait, closing needs only the reading of the shop: if the settle checks get no answer, it can still be closed.
- With four 5× generators at once, the stores took too long to answer two Incident 3 repairs; two at a time works, so that is the default. A game runs one.
- The fake shop and the complaints stay until the incident settles as Stable, about 3 minutes after the repair, although Grafana looks healthy after about 1.5. Stage O ties the shop to the telemetry.
- In the game, only action A can be applied until Stage N.

From Stage L: Incident 1 reads Stable between two crashes even before any repair, so a verdict only means something once the change is in effect and enough time has passed for the old trouble to show again. Also from Stage K: some endings depend on timing. On `n-DB`, whether the 2 GiB replicas run out of memory inside the check depends on how long the player investigated.

#### Rules (Opus review, agreed on 2026-12-01)

**1. Phases after an action:** *taking effect* → *watching* → *settled* (Close gives the verdict) → closed. **Close incident** replaces **Mark as resolved**, because an action may not resolve anything.

**2. Taking effect.** The game compares the system settings before and after the action. Every changed setting has one check that it is in effect. The action is in effect once all of them hold.

| Setting | In effect when |
|---|---|
| `release` | Only the new version serves requests (as today) |
| `replicas` | Pods available = pods desired = the new number |
| `memoryMiB` | Every serving pod's memory limit is the new value |
| `indexPresent` | Index build progress reaches 100% |
| `poolPerReplica` | Each pod's connection pool maximum is the new value |
| `postgresMaxConnections`, `dbSize` | PostgreSQL's connection maximum is the new value (for `dbSize`, after the switchover) |
| `pgBouncer` | PgBouncer reports clients |
| `cache` | Redis serves hits |
| `paymentProvider` | Payment calls go to the new provider |
| `admissionRps`, `clientBackoff`, `sqlTimeoutSec`, `restartEveryMin`, `paymentFlow`, `paymentGuard`, `paymentIdempotency` | Every pod has applied the new configuration (the `ConfigApplied` Kubernetes event, which the player sees in **Cluster events**) |

The last row needs the game to read the Kubernetes events from Loki, next to Prometheus. The alternative would be a per-pod configuration-revision metric in the simulator.

Measured: every built action takes effect within about 2 minutes. The slowest are the index (60–110 s) and the database switchover (about 2 minutes).

**3. Settled.** All three must hold:
- the action has been in effect for at least **1 minute**;
- the Stage L verdict has stayed the same for the last **1 minute** (readings every 30 s, each over the last 60 s, so about 2 minutes of data);
- no container has restarted in that minute.

A crash restarts the count, because between crashes Incident 1 reads Stable even before any repair. The settle time was 2 minutes at first; on 2026-12-01 it became 1 minute, to shorten the wait (live times: see the result above).

**4. Maximum wait: 7 minutes after the action**, the design's verification window. After that, Close always works and gives the current verdict, even if the action never took effect or the signals never stopped changing (crash loops). Nothing can get stuck.

**5. Calls made too early stay possible and counted**, as now (at most once per 15 s). The player still judges from Grafana when the change has worked. The "not yet" answer says only *still taking effect* or *signals still changing*, never the verdict.

**6. At closing**, the player sees the verdict and the two or three readings behind it: failing share, checkout delay, rejected checkouts. The verdict and the readings are saved for the final page.

**7. What to watch** is built from the changed settings: one line each, saying what shows the change is in effect and on which panel. Below them goes one line about the overview (failing share and checkout latency). The per-incident note stays where the incident needs it, like Incident 3's slow provider.

**8. What goes:** the per-incident conditions in `server/game/recovery.ts`, including Incident 2's "reservations no longer read in full", which only fits action A. Until Stage O, the shop and the reviews count as recovered when the incident settles as Stable.

**Accepted consequences:**
- A verdict says nothing about trouble that returns later than the watch. Incident 1 C settles as Stable about 4 minutes after the action and crashes again later, which shows in Incident 2. This is as agreed.
- On `n-DB`, the verdict depends on how long the player investigated before acting. It only affects what is shown, because the score comes from the final state.
- Closing an incident live takes a few minutes after the action (see the result above); the time skip below is the fast way.

**Done when:** each of the 12 built actions can be closed and none gets stuck. Done on 2026-12-01.

### Stage S — Time skip (Sonnet; Opus for the generator's history and the run switch)

Agreed on 2026-12-01 next to live closing; not built. The experiment, the flow and what it changes follow; the work list is at the end of this stage.

Why: with Stage M's first 2-minute rule, a played path spent about 11 of its 12.5 minutes waiting for incidents to settle (3.3–4.8 minutes each).

**The idea:** instead of waiting in real time, the generator writes the next stretch as history. It starts a new run whose past already contains what would have happened, and goes on live from there. Earlier choices are part of the system state, so their leftover faults show by themselves; nothing is hardcoded.

**Tested** with the committed simulator into the running stack. Each skip was 4 minutes of baseline, 5 of the incident, the action, and 15 minutes after it, all ending now:

| Skip | Generated in | Dropped | Stored | Closing at once |
|---|---|---|---|---|
| Incident 3, A (5×, heaviest) | 24 s | nothing | every metric minute; all 38,985 log lines | Stable, settled |
| Incident 2, A | 24 s | nothing | all 30,330 log lines; 92 of 100 sampled traces | Stable, settled |
| Incident 1, C | 9 s | nothing | all 8,335 log lines; 100 of 100 sampled traces | Stable, settled; the 8 crashes after scaling show on the restart panel |

- Starting the next incident the same way (20 minutes of history, the last 6 with the incident) took 21 s.
- **Grafana follows by itself.** A dashboard whose run variable asks for the run that is live now (`topk(1, max by (lab_run_id) (timestamp(k8s_deployment_desired{lab_run_id=~"r-.*"})))`) switched to a new run within one 10 s refresh, without a reload, and updated its URL.
- Limits: one run holds at most 25 minutes of history (Prometheus accepts samples up to 30 minutes old). The times above are on an idle machine; a busy one takes longer. 8 of 100 sampled traces were not found in Tempo in one run, which needs a look.

**Agreed flow per incident: both ways to close**
1. Investigate live, as now.
2. Apply an action; its rollout starts live, so the player can see it begin.
3. Then either:
   - **watch it live** and press **Close incident** when it has settled, by the Stage M rules (1-minute settle). Calls made too early are still counted; or
   - **Skip ahead 15 minutes**, at any time (about 25 s, shown as "Fifteen minutes later…"). The new run's history holds the incident as it went (up to 6 minutes), the action, and its aftermath, so what the player already watched is generated again: alike, not identical. The Stage M rules are read at the new "now", so the verdict appears at once.
4. **Continue** → "A week later…" (about 20 s), after either way: a new run with the next incident 6 minutes old, as a game starts today. Nothing worth watching happens before an incident builds up.

The result page says, per incident, whether the player watched live or skipped; skipping is not penalised.

**What it changes**
- Waiting per game falls to about 2–2.5 minutes when every incident is skipped (three skips of about 25 s and two of about 20 s).
- A skip reads the verdict 15 minutes after the action, however long the player investigated. A live close reads it a few minutes after; the two can differ when trouble returns later (Incident 1 C's crashes show only after a skip). The score comes from the final state either way.
- The player dashboards switch their run variable to "the live run", and **Open Grafana** no longer needs a run ID. Audit and verdict tools keep their own run names, which the dashboards ignore.
- A game becomes several runs (six for three incidents). The result page must add up failed requests across them, and **Review in Grafana** shows only the last run unless it gets one link per incident.
- Each run's seed comes from the game's seed and the step, so a game stays reproducible.
- Stage M's checks stay: they decide the verdict and what to watch, and its waiting rules apply to the live way.
- How far a skip looks ahead: 15 minutes (it shows Incident 1 C's crashes; a longer look does not fit the 25 minutes).

**Work**

- [x] **Missing traces:** find why 8 of 100 sampled traces were missing from Tempo in one test run, and fix it or bound it. Tempo discarded spans when too many traces were in progress at once (`live_traces_exceeded`); its limit is now 200,000 (`server/observability/tempo/config.yaml`), and all 625 sampled traces of the heaviest skip arrive.
- [x] **Generator:** `POST /run` takes a timeline (timed changes of state and scenario, ending now) as well as today's `leadMinutes`, within the 25 minutes. Each run's seed comes from the game's seed and the step.
- [x] **Game server:** (`POST /game/skip`, `server/game/history.ts`)
  - **Skip ahead** is available from the moment an action is applied. It starts a run whose history holds the incident (as long as it lasted, up to 6 minutes), the action 15 minutes back, and the aftermath, then closes the incident at once by the Stage M rules.
  - **Continue** always starts the next incident as a run with 6 minutes of it already behind it ("a week later"), from the system state the player left.
  - The saved game keeps every run with its time span, and how each incident was closed (live or skipped).
- [x] **Dashboards:** the run variable asks for the run that is live now, so an open Grafana tab follows each skip without a reload. **Open Grafana** no longer needs a run ID. A hidden `pin` variable narrows the view to one run, which the result page's review links use (a later run's history covers the same minutes). Generated by `build-player-dashboards.mjs` and linted by its test; audit and verdict runs keep names the variable ignores.
- [x] **Lab:**
  - The verifying bar offers **Skip ahead 15 minutes** next to **Close incident**.
  - A short "Fifteen minutes later…" or "A week later…" screen covers the wait.
  - The shop and the reviews follow the verdict after a skip, as after a live close.
- [x] **Result page:** failed requests add up over every run of the game; one **Review in Grafana** link per incident; "watched live" or "skipped ahead" per incident.
- [x] **Checks:** `npm run sim:verdicts` gets a skip mode that generates each action's aftermath instead of waiting, so all 12 take minutes, not half an hour. The built path is played in the browser both ways.

**Done when:** each of the 12 built actions can be skipped to its agreed verdict, the built path plays both ways in the browser, and an open Grafana tab follows every skip. Done on 2026-12-01.

Result: `npm run sim:verdicts -- --skip` gave all 12 their agreed verdicts, each closed 15–34 s after the skip on spare generators; the lab's own generator (in Docker) takes longer, about 40 s for Incident 3. In the browser, Incident 1 was skipped, Incident 2 watched live (3 min 12 s) and Incident 3 skipped, with a reload during the wait; the game took 7 min 38 s in total, against 12 min 32 s before.

Known limit: a skipped history always holds 6 minutes of the incident before the repair, so a skipped incident's failed requests do not depend on how fast the player was (a live one's do), and on Incident 3 those 6 minutes are most of the total. Nothing is scored on it.

Fixed after a review the same day:
- **Loki dropped logs during skips.** A history written in seconds went over Loki's 4 MB message limit and its intake limits (4 MB/s, 3 MB/s per stream): 2,906 lines were rejected as rate-limited and 5 batches were lost, all while skipping in a game. Loki's limits are raised (`server/observability/loki/config.yaml`) and the collector sends logs in batches of at most 4,000 lines. Checked: an Incident 3 skip with action B stored all 67,014 log lines and every sampled trace, and two such skips back to back through the lab's generator lost nothing.
- **Grafana had 512 MB and used about 420.** It has 1 GB now.

### Stage N — Follow the tree (Opus)

- [x] The saved game keeps the design node it is at; the fixed path in `server/game/path.ts` goes.
- [x] Each incident's run starts from the node's system state (Stage S's "a week later"), so the leftover faults of earlier choices show by themselves.
- [x] Stories, reviews, feedback and "what to watch" attach to the node (or to the shared correct answer), not to incident 1, 2 and 3. Review times count from the start of the incident's history, since a skip rebuilds it.
- [x] Every action whose destination has content can be applied; the others still say they are not available yet.

**Done when:** A → A → A plays as it does now, both live and skipped, and adding a branch needs only content. Done on 2026-12-01.

Result:
- `path.ts` now holds where a game can be (`situationOf` a design node, from `n-root`) and what each incident number decides (`STAGES`: its traffic, what comes before it, the ID the browser sees). The saved game keeps its node; a saved game whose node no longer matches the design is dropped.
- Stories (with each node's action order) are keyed by node in `content.ts`; feedback texts by node in `feedback/<node>.ts` (renamed from `incident-01..03.ts`).
- **Adding a branch** = a story in `content.ts` and a `feedback/<node>.ts` for each new incident node; `playable` then opens the actions that lead to it. A node a game ends at needs only the design's assessment, so **all four Incident 3 actions on the A → A path are playable now**, not only A. Played live: A → A → B ended Still failing on `n-AAB` (Degraded), with its risks on the result page.
- Unchanged until Stage O: the shop's fake failures are still per incident number, so every node of an incident shows the same shop.

### Stage O — The shop follows the telemetry (Sonnet)

- [ ] The shop in the lab takes failures and delay from the health snapshot of the live run, through the game server, so it changes at once after a skip.
- [ ] The fixed failure settings per incident in `src/sim/state.ts` go.

Open, from the review on 2026-12-01:
- **One reading for both.** While an incident settles, every 3-second poll of the lab already runs about 34 queries for the closing rules. The shop must reuse that reading, not ask again, or the load doubles with each open tab.
- **The reading is too coarse for the shop.** It has failed checkouts and the server error share of all requests, not errors per page. Showing "browsing works, checkout fails" apart from "everything fails" needs errors by route.

**Done when:** the shop behaves as Grafana shows for all 12 built actions.

### Stage P — All-paths test (Sonnet)

- [ ] An automatic check, on simulated time, that every available action applies, settles and gets a verdict, and that no route gets stuck.
- [ ] It builds each route the way Stage S's skips do, incident by incident, so it tests the histories a player actually gets.

Open, from the review on 2026-12-01:
- **More seeds.** The verdicts were checked with seeds 42 and 7, but a game's later runs use `42-1`, `42-2` and so on. Try several seeds per action, because some verdicts sit close to their limits.
- **Expected verdicts for the other 72 actions.** Only the 12 built ones are agreed. Proposal: derive them from the Stage K measurements with the Stage L rules, then review them in one go.
- **The generator container (256 MB) under the heaviest histories.** Branch C's crash loops reach about 4,000 requests per second; try them in the container before building that branch.

**Done when:** it covers the built actions and grows with each new branch.

## Afterwards

1. Branches one at a time (Sonnet), starting with **B at Incident 1**. Open, from Stage K:
   - **Branch C** falls into a permanent crash loop in Incidents 2 and 3 (94–100% errors) whatever the player does, which hides the Incident 3 lesson: live, the convoy traces appear only in the first 4 minutes, before the crash loop. Proposal: stagger restarts in the simulator, as Kubernetes backs off a crashing pod, so the shop limps instead of dying.
   - **`n-BD` A**, the correct Incident 3 answer, stays failing because of the earlier 15 s SQL timeout and immediate retries.
   Open, from the review on 2026-12-01:
   - **Feedback is the bulk of each branch.** Every new incident node needs a text for each report it can get. The 16 Incident 3 nodes share one correct answer, so a shared base with small additions per node would save most of it. Add a test that every playable node has complete feedback; today a missing text shows only when a player reports it.
   - **Write the story timing rules down where stories are written:** every incident opens 6 minutes old, and a skipped incident's history always holds 6 minutes of it before the repair.
2. The four optional in-between incidents. The game's model (`server/game/path.ts`) has no place for them yet, and the result page says "All three incidents".
3. System Health Score, **Guide** and **Help**. The final page must explain endings like `n-BD` A, say that Incident 3 action B was better than D although both read Still failing, and show the tier apart from what the player saw: Degraded endings range from 5% to 91% of checkouts failing.

## Working rules

- The model named beside a stage is a suggestion for the AI assistant doing it.
- Commit and push only when asked; `main` of this repository, and the original repository only when David says so.
- Changes under `server/` and to the shared design need no approval; mention them to Alexandru.
