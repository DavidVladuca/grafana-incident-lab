# Step 3 — Game engine and controller

Goal: turn the incident tree into something that can be played. Pure, shared game logic (actions, diagnosis, scoring) that is checked against all 64 paths of `grafana_incident_tree_v2.json`, plus a **controller** service that runs one game at a time: it starts a telemetry run, offers the current incident's four choices, checks diagnoses, applies the chosen action to the simulator, moves through the three incidents, the verification and recurrence runs, and produces the final report.

Step 3 does **not** include the lab UI (`src/App.tsx`, `src/components/`, `src/data/`), player dashboards, or any change to what `telemetry-sim` emits. Step 4 builds the UI against the controller's HTTP API and imports the pure logic from `src/sim/`.

## Definition of done

- [x] Every distinct action in the tree has an `ActionId`, a player-facing title, and a pure `applyAction(state, actionId)`; a table maps every choice title in the tree to an `ActionId`, and the plan lists each merge of two titles (see *Action mapping*).
- [x] Pure diagnosis functions classify a submission as primary / true-but-not-primary / wrong from the node's `rootCause` and `secondary`, record attempts, first-try success and true secondaries found, and handle the Incident 2 tie after action D. Every cause in every answer key resolves to an entry in `designMeta.diagnosisCatalog`, and every primary is a `cause` in `diagnosisKinds`.
- [x] A pure `score(state)` returns the residual issues with severities for the verification run (V) and the recurrence run (R) and the health tier from `designMeta.scoringEngine`. It reads only `SystemState`.
- [x] The 64-path test passes: all 64 root-to-leaf paths, every step reproduces `designMeta.states` for the child (normalized), every leaf's health matches `score()`. Contradictions in the design data are listed under *Design issues* and marked as known failures, never patched.
- [x] `src/sim/` stays free of Node APIs (the root `tsc -b` compiles it with the DOM lib and no Node types).
- [x] `game-controller` runs in Compose profile `game` on `lab-net`, port `127.0.0.1:4500`; one game at a time; all timing values live in one config file.
- [x] A full game played through the controller API against the running stack ends in a final report, along the path that ends Resilient; the API never returns `immediate`, `later`, `notes`, health or answer keys before they are revealed.
- [x] `npm run build`, `npm test`, `npm run obs:smoke` and `npm run sim:smoke` pass.

Simulator addition (documented in step 2, "Where the build differs"): `GET /state` gains `settled` and `settledAt`, so the controller can wait for a state change to finish playing out without reading the simulator’s internals.

## Where it fits

```
 lab UI (step 4)  ── HTTP :4500 ──▶  game-controller ── HTTP :4400 ──▶ telemetry-sim ──▶ OTLP ──▶ stack
   imports src/sim/{actions,diagnosis,scoring}        (control API, step 2)
```

The controller owns the *game*; the simulator owns the *system*. The simulator never reads the tree. The controller reads the tree only as the game script: the four offered choices per node and the diagnosis answer key. It never reads a state or a health from the tree: state changes come from `applyAction`, health from `score()`. The tests are what compare those with the tree.

## Key decisions

| Decision | Reason |
|---|---|
| **Pure logic in `src/sim/`**, no Node APIs; tests and the controller live outside it. | The lab UI imports it in step 4. The root tsconfig (DOM lib, no Node types) enforces this on every build. |
| **Actions are a table of small functions**, one per `ActionId`, composed from a few helpers (`rollout()` re-applies the default manifest). | The rules in `designMeta.rules` appear once, in one place, and the path test checks the result against the 85 design states. |
| **Choice titles map to `ActionId` through an explicit table** in `src/sim/actions.ts`, with a test that every title in the tree is mapped and every mapping is used. | The tree words the same action in several ways. A fuzzy match would hide mistakes. |
| **Scoring is a rule table over `SystemState`**: one rule per residual issue kind, each giving a V and an R severity. | `scoringEngine` defines tiers and invariants but not the per-issue severities; they are derived from the 64 leaves' V and R text (see *Scoring rules*). Only `SystemState` is an input, so telemetry or node IDs can never leak in. |
| **The leaf tier is checked, and the leaf's issue lists are cross-checked as a weaker second test.** | The leaves list only the top three issues per run, so lists are compared as subsets. |
| **Answer keys are parsed from the tree's `rootCause` / `secondary` text** with one recognizer per catalog entry, then validated against the catalog. | The design says the key lives in those fields. A per-node hand-written table would drift. Recognizers are explicit, tested, and fail loudly on unrecognized text. |
| **The controller keeps its own `SystemState`**, starting at `INITIAL_STATE`, and pushes it to the simulator with `PUT /state`. | Game state is not derived from node IDs. The tree node ID is only used to find the next offered choices. |
| **Player-safe API**: choice titles, catalog names, verdicts, run ID, phase. No `immediate`, `later`, `notes`, health, key or tier until the final report. | Those fields spoil the investigation. The report reveals the tier, issues and answer keys. |
| **One config file for timing** (`server/controller/config.ts`), with one env override (`CONTROLLER_TIME_SCALE`). | Timing needs tuning, and a full game must be playable fast during development. |

## Action mapping

`ActionId` list, with the tree titles each one covers. A row with more than one title is a merge.

| ActionId | Player-facing title | Tree titles (merged where more than one) |
|---|---|---|
| `patch-leak` | Deploy the leak patch | "Patch retained-request memory leak (safe hotfix)"; "Deploy the leak patch" **(merged)** |
| `rollback` | Roll back to the previous stable release | "Roll back to previous stable release" |
| `scale-replicas-4` | Scale the API to 4 replicas | "Scale API from 2 to 4 replicas"; "Add 2 more API replicas (2 → 4)"; "Scale to four 2-GiB API replicas" **(merged, 3 titles; the 2 GiB limit persists because memory is not part of the action)** |
| `raise-memory-2gib` | Raise pod memory limit 512 MiB → 2 GiB | same |
| `create-index` | Create the missing composite index concurrently | same |
| `add-cache` | Add a 5-minute availability cache | "Add 5-minute Redis availability cache"; "Cache availability for 5 minutes" **(merged)** |
| `raise-pool-45` | Raise per-replica DB pool 20 → 45 | same |
| `cap-pool-24` | Cap DB pool per replica 45 → 24 | same (**not** merged with `cap-pool-12`: different resulting value) |
| `cap-pool-12` | Cap DB pool per replica 20 → 12 | same |
| `rate-limit-50` | Rate-limit checkout to 50 req/s | same (appears under two nodes) |
| `batched-hotfix` | Deploy the batched-availability hotfix | "Deploy batched-availability hotfix to the legacy release"; "Deploy the batched-availability hotfix to the legacy release" **(merged, wording only)** |
| `db-tier-up` | Scale PostgreSQL up one tier | same |
| `sql-timeout-15` | Increase SQL statement timeout 2 s → 15 s | same |
| `sql-timeout-2` | Restore SQL statement timeout 15 s → 2 s | same |
| `pgbouncer` | Add PgBouncer in front of PostgreSQL | same |
| `max-connections-150` | Raise PostgreSQL max_connections 60 → 150 | same (not merged with `db-tier-up`: the tier also sets `dbSize`) |
| `rolling-restart-5` | Schedule rolling restart every 5 minutes | same |
| `restructure-checkout` | Deploy checkout with payment authorization outside the DB transaction | same (sets `paymentFlow=short-transaction` **and** `paymentIdempotency=true`, per the design states; is a release rollout) |
| `payment-guard` | Add a 2 s payment timeout + circuit breaker | same |
| `failover-secondary` | Fail over to the secondary payment provider | same |
| `client-backoff` | Enable client exponential backoff with jitter | same |
| `payment-idempotency` | Add payment idempotency keys and stop retrying on ambiguous timeouts | same |

The final table (with every raw title) is generated from the code and printed by the path test.

### Rules in `applyAction`

- **Release rollouts** (`patch-leak`, `rollback`, `batched-hotfix`, `restructure-checkout`) re-apply the default manifest: `replicas = 2`, `memoryMiB = 512`. App config, DB/infra settings and cron schedules persist.
- `patch-leak`: `new-leaky → new-safe`, `memoryLeak = false`. `rollback`: `release = legacy`, `memoryLeak = false`. `batched-hotfix`: `legacy → legacy-patched`.
- `db-tier-up`: `dbSize = large`, `postgresMaxConnections = 150`. No rollout.
- A rollout never touches `indexPresent`; a rollback does not build the index (revision note in the design).
- **Normalization for comparing states** (the design's merge rule): `indexPresent` is ignored under a legacy release (`legacy`, `legacy-patched`), because those releases never query the unindexed table.

## Diagnosis

`src/sim/diagnosis.ts`:

- `buildAnswerKey({ rootCause, secondary }, catalog)` → `{ primary: string[], secondary: string[] }` of catalog entry names. Primary comes from the text right after each `Category → ` in `rootCause` (two entries for the tie). Secondary comes from the `secondary` segments, after removing sentences that deny a cause ("does not help", "is NOT involved", "not evidence"), plus the other half of a tie.
- `checkDiagnosis(key, name)` → `'primary' | 'true-secondary' | 'wrong'`.
- `recordDiagnosis(record, key, name)` → new record with `attempts`, `firstTry` (true only if the first submission is a primary), `solved`, `secondariesFound` (true secondaries submitted, plus the other tie member once solved). Retries are unlimited. A diagnosis already submitted counts as an attempt but is not recorded twice.
- Tests assert, for all 21 incident nodes: at least one primary; every primary is a `cause` in `diagnosisKinds`; every name exists in the catalog; only `n-D` has two primaries; a snapshot of the 21 keys is reviewed by hand once.

## Scoring rules

`score(state)` → `{ V: Issue[], R: Issue[], tier, minorCount }`, where an `Issue` is `{ id, label, severity: 0|1|2|3 }`. The rule table below was derived from the V and R lines of the 64 leaves, then checked against them by the leaf cross-check.

| Issue | Present when | V | R |
|---|---|---|---|
| Payment call holds the transaction (convoy) | `paymentFlow = inside-transaction` | primary, no guard: 3 · guard: 2 · secondary, no guard: 1 | primary, no guard: 3 · guard: 2 · secondary: 3 (a second degradation repeats it); secondary + guard: 2 |
| No idempotency key | `paymentIdempotency = false` | 1 | 2 |
| No payment timeout / circuit breaker | `paymentGuard = none` | 0 | 1 |
| Retry storm (no client backoff) | `clientBackoff = false` | 0 | guard on or rate limit on: 2 · otherwise 1 |
| Memory leak active | `memoryLeak` | `memoryMiB ≥ 2048`: 1 · otherwise 2 | 3 |
| Missing index | new release, `indexPresent = false` | masked by cache or rate limit: 1 · otherwise 2 | 2 |
| Legacy N+1 | `release = legacy` | masked by cache or rate limit: 1 · otherwise 2 | 2 |
| Still on a legacy release (feature regression) | `release` is `legacy` or `legacy-patched` | 0 | 1 |
| Cache stampede and stale stock | `cache = naive-5min` | 1 | 2 |
| Rate limit sheds legitimate checkouts | `admissionRps ≠ null` | 1 | 2 |
| Connection ceiling | `replicas × pool > max_connections` and no PgBouncer | inside-transaction: 2 · otherwise 1 | 2 |
| Permissive SQL timeout | `sqlTimeoutSec > 5` | 1 | 2 |
| Scheduled restarts abort payments | `restartEveryMin ≠ null` | 2 | 2 |

Tier (from `scoringEngine.tiers`): **Outage** if any V is critical; else **Degraded** if any R is critical or any V is major; else **Stable with debt** if any R is major or there are more than two minor issues; else **Resilient**. "Minor issues" are the issues whose worst severity over V and R is minor. The invariants (leak on is never above Degraded; payment inside the transaction with the primary provider and no guard is Outage; failover alone is at best Degraded) follow from the rules and are tested as invariants over all 64 leaves and over a sweep of generated states.

## Game flow

```
POST /game/start ─▶ run started at INITIAL_STATE, preset incident-1
   │
   ▼  for incident i = 1..3 (node = n-root, then the chosen child, then its child):
 diagnosing ─ POST /game/diagnosis (unlimited retries) ─ primary found ─▶ choosing
 choosing ── POST /game/action {choice} ─▶ applyAction ─▶ PUT /state ─▶ settling (wait for the simulator's transitions)
   ▶ hold (the player sees the recovery) ▶ preset incident-(i+1)
   │
   ▼  after incident 3's action: settling ▶ verification preset (V duration) ▶ recurrence preset (R duration) ▶ report
GET /game/report
```

Choices stay locked until the primary diagnosis is found. A merged node (n-DA → n-CB) keeps its own children; the controller follows `target` links, so merging never changes what the player is offered.

### Controller HTTP API (`:4500`, `127.0.0.1`, CORS for the lab on `:5173`)

| Method | Path | Result |
|---|---|---|
| `GET` | `/health` | `200` when the service is up and the simulator is reachable |
| `POST` | `/game/start` | `{ seed? }` → starts a new game (abandoning any running one) and returns the game view |
| `GET` | `/game` | the game view: `{ gameId, runId, phase, incident: { number, name }, symptoms, catalog, diagnosis: { attempts, solved, feedback[] }, choices: [{ id, title }] \| null, phaseEndsAt }` |
| `POST` | `/game/diagnosis` | `{ diagnosis }` (a catalog name) → `{ verdict, message, solved }`; verdict is `primary`, `real-not-root` or `wrong`, with a hint-free message |
| `POST` | `/game/action` | `{ choice }` → `409` until the diagnosis is solved; otherwise applies the action and starts settling |
| `GET` | `/game/report` | `409` until the game is over; then tier, V and R issues, per-incident actions, attempts, first-try and secondaries, and the revealed answer keys |
| `POST` | `/game/stop` | ends the game and stops the simulator run |

What the game view shows about an incident: the incident name from `events[i].name` and the node’s `symptoms` (the customer-facing description). It never shows `events[i].trigger` / `objective`, `scenario`, `evidence`, `rootCause`, `secondary`, `notes`, or a choice’s `immediate` / `later` / `notes`: those describe the defect or the answer. One serializer builds every response, and an API test scans responses for those field names and strings.

## Repository layout

```
src/sim/
  actions.ts        ActionId, ACTIONS, applyAction, normalizeState, title → ActionId table
  diagnosis.ts      answer-key builder, checkDiagnosis, recordDiagnosis
  scoring.ts        score(state) and the rule table
  tree.ts           types for the parts of the tree file the logic and the controller read
server/controller/
  main.ts           entry, config, listens on :4500
  config.ts         every timing value, one env override
  game.ts           the game state machine (no HTTP, injected simulator client and clock)
  api.ts            HTTP API
  sim-client.ts     tiny fetch client for telemetry-sim's control API
  tsconfig.json     Node types, erasable syntax; included in npm run build (step 4 removed src/sim/state.ts, the only lab-only DOM file, so nothing is excluded now)
  test/             actions, diagnosis, scoring, paths (the 64-path test), game (fake simulator, no-spoiler scan, HTTP API)
server/scripts/game.mjs     game:up / game:down / game:play (plays a path through the API and prints a transcript)
```

Compose: `game-controller` in profile `game`, a pinned `node` image (same tag as the simulator), `server/controller`, `src/sim` and the tree JSON bind-mounted read-only, `mem_limit: 128m`, port `127.0.0.1:${CONTROLLER_PORT:-4500}:4500`, on `lab-net`, `SIM_URL=http://telemetry-sim:4400`. It expects `obs:up` and `sim:up` first (the simulator starts its own idle run; the controller replaces it with `POST /run`).

## Work breakdown (in order, each pushed to main when it works)

1. **Plan** (this file).
2. **Actions.** `src/sim/actions.ts`, the title table, `normalizeState`; unit tests for each action and each rule.
3. **Diagnosis.** `src/sim/diagnosis.ts`, tree types, answer-key tests over all 21 incident nodes.
4. **Scoring.** `src/sim/scoring.ts`, tier and invariant tests, leaf cross-check.
5. **64-path test.** Walk every path through `target` links; report every mismatch; known failures from *Design issues*.
6. **Controller.** `server/controller/*`, a small `settled` field in the simulator's `GET /state` (documented in step 2's "Where the build differs"), Compose service, scripts, `game:play`; tests with a fake simulator; a real game against the running stack.
7. **Docs.** `server/README.md`, `CLAUDE.md` plans list, this plan's checklist.

Before every push: `git pull --rebase`, `npm run build`, `npm test`, `npm run obs:smoke`, `npm run sim:smoke`.

## Design issues

Contradictions found in `grafana_incident_tree_v2.json`. The JSON is a shared contract and is not edited. Each is marked as a known failure in the test it affects.

1. **`n-DDC` omits the rolling-restart issue.** Its final state has `restartEveryMin = 5` (a cron schedule persists per the design rules, and the leak patch does not remove it), but its V and R lists do not mention "5-minute rolling restarts" while the three other leaves with that schedule (`n-DDA`, `n-DDB`, `n-DDD`) do. The tier (Outage) is unaffected. Affects only the issue-list cross-check.
2. **`n-B` root cause wording does not match the catalog.** The text says "Legacy N+1 availability query in the rolled-back release"; the catalog entry is "Legacy N+1 query execution". The recognizer matches on the N+1 phrase; the wording difference is recorded here.

**No contradiction was found in the states or the health tiers.** All 64 paths reproduce `designMeta.states` step by step (from the design parent and replayed from `INITIAL_STATE`) and all 64 leaves score to their health, so `KNOWN_FAILURES` in the path test is empty. The two issues above concern only the text of the issue lists and the catalog wording. Both are recorded as known cases in the tests (`n-DDC` in `scoring.test.ts`; the `n-B` wording in `diagnosis.test.ts`).

*(More are added here as the tests find them.)*

## Risks

- **The inferred severities are a hypothesis.** The tiers are checked against all 64 leaves, and the lists against the (top-three) leaf text. A rule that fits the leaves but is physically odd is noted in the rule table.
- **Answer-key parsing from prose.** Recognizers can miss a rephrasing. The tests fail on unrecognized text and on any node with no primary; the snapshot makes a change visible.
- **Settling takes a long time** (an index build is about 1–2 minutes, rolling deploys about a minute per pod), so a full game takes a while at real speed. `CONTROLLER_TIME_SCALE` shortens the hold, verification and recurrence waits (not the simulator's own transitions).
- **Spoilers through the API.** One shared serializer builds every response, and a test scans responses for the secret field names and strings.

## Out of scope for step 3

The lab UI, player dashboards and alerts, real services and k6, persistence of past games, multiple concurrent players, and any change to what `telemetry-sim` emits.
