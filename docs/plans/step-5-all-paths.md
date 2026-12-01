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
- **At closing, the game says only what is visible:** Stable, Partly stable or Still failing. It does not say whether the action was the best one; hidden costs show in later incidents and on the final page. The verdict covers the 15 minutes after the action, whenever and however the incident is closed (Stage V).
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

**6. At closing**, the player sees the verdict and the two or three readings behind it: failing share, checkout delay, rejected checkouts. The verdict and the readings are saved for the final page. *Replaced on 2026-12-01 by Stage V: the verdict covers the 15 minutes after the repair, whenever the incident is closed, and a fourth reading shows the pods restarted.*

**7. What to watch** is built from the changed settings: one line each, saying what shows the change is in effect and on which panel. Below them goes one line about the overview (failing share and checkout latency). The per-incident note stays where the incident needs it, like Incident 3's slow provider.

**8. What goes:** the per-incident conditions in `server/game/recovery.ts`, including Incident 2's "reservations no longer read in full", which only fits action A. Until Stage O, the shop and the reviews count as recovered when the incident settles as Stable.

**Accepted consequences:**
- A verdict says nothing about trouble that returns later than the watch. Incident 1 C settles as Stable about 4 minutes after the action and crashes again later, which shows in Incident 2. This is as agreed. *(Stage V: the verdict now covers the 15 minutes, so a crash that comes within them counts.)*
- On `n-DB`, the verdict depends on how long the player investigated before acting. It only affects what is shown, because the score comes from the final state. *(Stage V: it no longer does.)*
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
- A skip reads the verdict 15 minutes after the action, however long the player investigated. A live close read it a few minutes after, so the two could differ when trouble returned later (Incident 1 C's crashes showed only after a skip). *Stage V removed that: a live close also writes the rest of the 15 minutes, and both give the verdict agreed for the repair.* The score comes from the final state either way.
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

- [x] The shop in the lab takes failures and delay from the health snapshot of the live run, through the game server, so it changes at once after a skip.
- [x] The fixed failure settings per incident in `src/sim/state.ts` go.

**Done when:** the shop behaves as Grafana shows for all 12 built actions. Done on 2026-12-01.

Result:
- `server/game/shop.ts` reads each endpoint apart (failed share, rejected share, p50 and p95 over the last 30 s) with three queries. The reading comes with `GET /game`; one reading serves every tab that asks within 2.5 s, and so does the closing assessment made while an incident settles.
- The lab passes it to the shop through `src/sim/state.ts`; `src/shop/traffic.ts` draws each request's delay and outcome from it. Product pages use the products and availability endpoints, **Add to cart** the cart endpoint (it can now fail), payment the checkout endpoint. Declined cards (402) are not faked.
- While a new run is written the shop keeps its last reading; with no game it works.
- `npm run sim:verdicts -- --skip` now also compares the shop's checkout reading with the health reading: all 12 matched. In the browser, Incident 3 broke product pages as Grafana showed (about 86% failing), and after repair A they loaded in about 0.1 s while checkout took about 5 s, the slow provider.
- The shop follows the telemetry as it happens, so it recovers a little before the reviews, which still wait for the incident to settle.

### Stage P — All-paths test (Sonnet)

- [x] An automatic check, on simulated time, that every available action applies, settles and gets a verdict, and that no route gets stuck.
- [x] It builds each route the way Stage S's skips do, incident by incident, so it tests the histories a player actually gets.

**Done when:** it covers the built actions and grows with each new branch. Done on 2026-12-01.

Result:
- `npm run test:paths` (`test/lab/all-paths.paths.ts`) plays every repair the game offers through the real game server and simulator on a virtual clock, closing each both ways (skip and live), then goes on to the next incident or the end. It also checks the shop against the verdict's numbers, that every incident offers a repair, and the agreed verdicts of repairs not offered yet. No lab services are needed: an in-memory store (`test/lab/offline-metrics.ts`) answers the game's Prometheus and Loki queries. It has 32 checks since Stage V (about 15 minutes per seed); it is not part of `npm test`.
- The store's readings match the live stack's for all 12 skips of seed 42. A deliberately wrong expected verdict makes the test fail.
- It grows by itself: a new branch's repairs are found from the design and `playable`, and fail the test until their verdicts are entered in `server/game/expected.ts` (also used by `npm run sim:verdicts`).
- **More seeds:** every run of a game derives its seed from the game's, and the test plays with the game's own (42); `PATHS_SEEDS=42,7 npm run test:paths` adds others (about 15 minutes each since Stage V).
- **The other 72 verdicts** are proposed in [`docs/audit/proposed-verdicts.md`](../audit/proposed-verdicts.md), measured with the Stage V window and 4 seeds (17 Stable, 4 Partly stable, 51 Still failing), with 1 flagged to check (`n-DC` A). **Not yet agreed.**
- **Generator container:** branch C's heaviest histories peak at about 110 MiB of 256, with no restart.

### Stage V — One verdict for the 15 minutes after a repair (Opus to plan; Sonnet to build)

Agreed and built on 2026-12-01. Replaces Stage M's rule 6 (verdict at the moment of closing) and its accepted consequences about timing.

**Why.** The verdict is read from one moment, and 26 of the 84 repairs leave the memory leak running: the pods run out of memory together every 4–5 minutes, and the shop reads Stable between two crashes and Still failing during one. Incident `n-D` repair C, seed 42, minute by minute after the repair: `FSSSFPSSSPFPSSS`, with 4 restarts. So the verdict depended on when the player closed, and live closing (which waits for a quiet minute) tended to catch the shop at its best.

Measured offline for 12 repairs (the 5 flagged in [`proposed-verdicts.md`](../audit/proposed-verdicts.md), the leak cases and stable controls) with 4 seeds (42, 7, 42-2, 42-5), closing at any minute from 3 to 15:

| Way of judging | Repairs whose verdict depends on seed or moment |
|---|---|
| One reading at closing (today) | 6 of 12 |
| Mean, worst or majority of the minutes since the repair | 4 to 6 |
| Any of those with "a restart means not Stable" | 7 |
| **Mean of minutes 2–15 after the repair** | **1** (`n-DC` A, by seed only) |
| The same with "a restart means not Stable" | 2 |

Only a window that is the same whenever the player closes removes the effect. A crash rule makes things worse, because restarts come at different moments.

#### Rules (agreed on 2026-12-01)

1. **The verdict is the shop over the 15 minutes after the repair:** the Stage L limits applied to the mean of the one-minute readings at minutes 2 to 15 (the first minute is the rollout). It is the same whether the player closes live or skips, and whenever they close.
2. **The game takes it from `server/game/expected.ts`**, by node and action, so closing needs no reading to give it. The telemetry is held to the table by the tests (work below), not at closing. A node's repairs can be applied only once the node has its agreed verdicts.
3. **No crash rule.** Restarts do not decide (as in Stage L), but become a fourth reading at closing, "Pods restarted", so the crashes behind a verdict show. A crash rule would turn the agreed Stable of `n-root` C and `n-DB` A into Partly stable and still flip 2 of 12.
4. **Closing live also moves on to 15 minutes after the repair.** Close incident keeps Stage M's gate (the change in effect, 1 minute settled, early calls counted). Once it passes, the game writes the rest of the 15 minutes as history, as a skip does ("Fifteen minutes after your action…", about 25–40 s), and closes there. The readings and Grafana then show the same 15 minutes the verdict covers: after `n-root` C the player can see the crashes that start about 9 minutes after the repair. Live watching stays the way to see the repair take effect and to judge when it has settled; both ways then end on the same history, because each run's seed comes from the game and the step.
   - Not chosen, the version with no wait: give the table's verdict at once, with readings "since your action" and the line *"The verdict covers the 15 minutes after your action, not only what you watched."* For the leak repairs the readings would then contradict the verdict (`n-D` C at minute 3: 0% failing, verdict Still failing).
5. **Readings at closing** are means over minutes 2–15 of the 15-minute history: failing (provider errors aside), checkout p95, checkouts rejected, pods restarted. The heading says "The 15 minutes after your action". If they cannot be read, the verdict still shows and the readings say *Not available*.
6. **The reviews** recover when the agreed verdict is Stable: while watching live once the incident has settled, and in the story 3 minutes after the repair (as a skip does now). The shop goes on following the telemetry (Stage O).
7. **`n-DC` A is Still failing.** Over the 15 minutes it fails 17–52% of checkouts with 4–8 restarts; only seed 7 stays just under 20% without slowness (Partly stable), so 3 of the 4 seeds read Still failing.

What this changes for players: a repair that holds for a few minutes and then crashes again reads the same whether the player closed at minute 2 or skipped. Closing live takes about 30 s longer than now (with rule 4).

#### Work

- [x] **Window reading:** `readWindow(metrics, runId, appliedAtMs)` in `health.ts`: the mean of the one-minute readings at minutes 2–15 after the repair, and the restarts over them. Check that one 14-minute query gives the same verdicts on the 12 repairs and 4 seeds; use it if it does (fewer queries), otherwise the mean.
- [x] **Game server:** closing takes its verdict from `expected.ts`; a closure keeps the window reading; Close incident, once its gate passes, writes the rest of the 15 minutes as a skip does (rule 4); the reviews follow the agreed verdict (rule 6); a node without agreed verdicts offers no repair.
- [x] **Lab:** the closing bar's heading and status line say the verdict covers the 15 minutes after the action; the fourth reading, "Pods restarted". Texts in `src/data/`.
- [x] **Checks:**
  - `npm run test:paths` measures the 15-minute verdict on every route's history, for both ways of closing, and fails when it differs from `expected.ts`; with `PATHS_SEEDS` it does the same for other seeds.
  - `npm run sim:verdicts -- --skip` compares the window verdict with the table on the running stack.
  - A test that the verdict does not depend on when the player closes: on the built repairs, closing live at minutes 2, 4 and 7 gives the same closure.
- [x] **The other 72 verdicts:** measure all 84 repairs offline with the window and 4 seeds (no lab services needed) and replace the proposals in `proposed-verdicts.md`, which come from Stage K's 2-minute windows. Each repair whose seeds disagree is flagged; they are agreed with each branch.
- [x] **Plan and docs:** Stage M's rule 6, Stage S's "What it changes" and `CLAUDE.md`'s closing summary say the verdict covers the 15 minutes.

**Result (2026-12-01):**
- One 14-minute query against the mean of the 14 one-minute readings: 1 of 48 (12 repairs × 4 seeds) differs, so the mean is used (`readWindow`).
- `npm test`: 343 passed. `npm run test:paths`: 32 checks pass for each of the seeds 42, 7, 42-2 and 42-5 (about 15 minutes per seed). Live closes at minutes 2 and 7 give the same readings as the skip.
- The 72 other repairs re-measured with the window: the same split as before (17 S, 4 P, 51 F). Of the five repairs flagged earlier, four are settled (`n-D` C and A are F, `n-DB` A is S, `n-AD` B is P); only `n-DC` A depends on the seed, and rule 7 already makes it Still failing.
- Browser: the overlay, the heading, the four readings and an early close that writes nothing all work. The check found that the lab gave up on a close after 20 s, while one that writes history takes longer; `closeIncident` now waits as long as a start does.

**Afterwards (2026-12-01), the waits:**
- Measured on the live stack: a written history is readable about 0.4 s after the generator returns, and the 14 one-minute reads take 0.2–0.4 s in all, so reading them in parallel would gain nothing. The fixed 10 s wait before reading was wasted: it is now 2 s (`WRITTEN_SETTLE_MS`), then a read every 2 s until the last minute arrives (up to 15 reads). `INGEST_MS` stays for a live run, whose newest samples really do take a few seconds.
- What is left of the wait is the generator writing the history: about 8 s for Incident 1, 25–30 s for the 5× traffic of Incidents 2 and 3 on an idle machine, and over 90 s on this one when free memory was near zero.
- The overlay now shows a progress bar. The generator's `/health` reports `writing` (how far the history has got), the game server passes it on as `writingProgress`, and the lab polls every second while a history is written. Without an answer the bar slides instead.
- The closing readings sit on one row (four columns; two below 1100 px).
- A live close was played in the browser after the timeout fix: it finished without error (about 3 minutes on the starved machine, close to the lab's 240 s limit).

**Done when:** each of the 12 built repairs gets its agreed verdict both ways, at whatever moment it is closed and with each of the four seeds; `npm run test:paths` checks it; and the built path is played in the browser once live and once skipped.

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
