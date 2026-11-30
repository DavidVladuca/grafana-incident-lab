# Stage K — Audit of the design against the simulator

Done on 2026-11-30 for `docs/plans/step-5-all-paths.md`. The first run changed nothing and only said what should change, and where. The same day, the fixes and design changes were made and the audit was run again: see [After the fixes](#after-the-fixes).

The **Situations** and **Actions** tables below are from the first run. [`stage-k-measurements.json`](stage-k-measurements.json) now holds the second run.

## How it was measured

- **Offline, every situation and every action** — `npm run sim:audit` (`server/sim/audit.ts`) runs the simulator on a virtual clock with seeds 42 and 7 and takes a reading every 30 s of what the player could read in Grafana:
  - **Situations** run for 10 minutes. Incident 3 runs one minute of baseline first, as the evidence tests do.
  - **Actions** run the situation for 4 minutes, apply the target node's state, then keep going for 20 minutes.
  - **Incident 3 actions** then run the design's recurrence (both providers slow) for 2 virtual hours, with seed 42 only and one reading every 10 minutes.
  - **The numbers:** window means are in [`stage-k-measurements.json`](stage-k-measurements.json). Windows are minutes after the action: before (−2–0), 0–2, 2–4, 4–7 (the design's 7-minute verification), 8–10 and 10–20; recurrence uses its first and last 30 minutes.
- **Live, into Grafana's own stores** (`npm run sim:audit:live`, `server/scripts/audit-live.mjs`) — for each of the 17 different evidence texts, a second generator (port 4410, so the lab's run was untouched) backfilled 14 minutes, ran the node's state for 10, and sent it through the collector. Then:
  - every Prometheus query on the four player dashboards was evaluated;
  - Loki was searched for the log lines the texts mention;
  - Tempo was searched for the trace shapes.

  All the queries returned data, and a panel was empty only when its feature was off (Redis without the cache, PgBouncer without PgBouncer). These runs appear as `audit-n-…` in the run list until the next `npm run lab:fresh`.
- **Shares** are of all requests unless they say checkouts. **Failed checkouts never count a 402 (card declined)**, about 1.2% of checkouts, because the shop worked.
- **Seeds 42 and 7 agree** within a few percent everywhere, except where a crash loop starts at a different time (M6).

## Mismatches

Each mismatch has one recommendation. What was done is in [After the fixes](#after-the-fixes).

| # | Mismatch | Where | Recommendation | Why |
|---|---|---|---|---|
| M1 | Every primary payment call takes 4–6 s; the design makes 25% of them slow (`slowRequestFraction 0.25`). With the 2 s timeout every call fails, so the breaker never closes and **every checkout fails** | All 16 Incident 3 **B** actions; also how severe every Incident 3 situation is (97% of checkouts fail) | **Fix the simulator**: make 25% of primary calls slow (the recurrence secondary too) | The design states the fraction. With 25% slow, about 25% + 5% of calls fail, under the breaker's 50% threshold: "some valid purchases fail", as the design says. Re-run the Incident 3 evidence tests: the convoy should still form (mean hold about 1.4 s), but it needs checking |
| M2 | The provider returns 5% server errors (`slowPrimary().errorRate` in `contract.ts`); the design says 8% | Incident 3, all endings | **Change the design** to 5% | The 8% is marked "reference assumptions — not empirically calibrated". The built game, the evidence tests and `ARCHITECTURE.md` already use about 5%. Either value stays under Incident 3's 1% recovery limit (checkouts are 5% of requests) |
| M3 | Stale stock is not modelled: nothing in the simulator or Grafana shows it | `n-A` B and `n-B` B later; `cache.ttl_stampede` | **Change the design**: keep stale stock as a hidden cost for the final page; the visible part is the 5-minute refresh dips | The player cannot be asked to see something no panel shows |
| M4 | Lock waits and idle-in-transaction sessions are not visible **per SKU**: lock metrics are per table (`inventory`), and lock logs and `UPDATE inventory` spans carry no SKU | 15 of the 16 Incident 3 evidence texts | **Change the design**: say "on the inventory table" / "on hot rows" | The claim is about cause, not something the player must read. A SKU attribute on spans is possible later, but nothing needs it |
| M5 | When no pod is ready, requests vanish: they are not counted as errors. An OOM that takes both pods down (they crash together) shows as a dip in requests per second, not as 5xx, and a crash loop reads as 0% errors | `n-root` ("5xx become more common": measured 0.01–0.02%); every crash loop in M6 | **Fix the simulator**: count requests that find no ready pod as 503 (an ingress-style "no healthy upstream"), with logs | Otherwise a dead shop looks healthy on every share panel, and Stage L would call it Stable |
| M6 | Four 512 MiB replicas with the leak at 5× traffic crash every ~2 minutes. A pod that restarts alone takes all the traffic and dies within seconds, so the shop falls into a crash loop with **no traffic at all** | `n-C` (seed 7 from 6.5 min); after `n-C` A, C and D (from about 4 min); Incident 3 `n-CA` and `n-CC` (from about 4 min) and `n-CD` (by about 8 min); their A, B and D actions | **Change the design**: `n-C` A/C/D immediate texts promise recovery, and the `n-CA`/`n-CC`/`n-CD` evidence says "restarts are far later than the convoy" | The design's own `derivedLeakTimesSec` gives 148 s for 4 × 512 MiB at 75 rps, and those end nodes are already tiered Outage. Decide with Alexandru whether the crash loop should stay: it hides the Incident 3 evidence on these nodes |
| M7 | The legacy release's N+1 causes no customer-visible slowness at 5×: checkout p95 0.32 s, failed checkouts 0.2%. The evidence (12–19 queries per checkout, index scans, DB CPU 47%) is visible | `n-B`; everything after it in branch B (`n-B` D changes nothing because nothing is wrong) | **Fix the simulator**: the design gives the N+1 a capacity of 40 rps, below the 75 rps peak (`legacyNPlusOneCapacityRps`) | Incident 2 on branch B has no symptom to investigate |
| M8 | The 50 req/s checkout limit rejects **about 70% of checkouts**; the design says 33% (`traffic.rejected_good_checkouts`) | `n-A` D, `n-C` D; `n-AD` and `n-CD` and all their actions | **Fix the simulator**: checkouts arrive at 20/s at normal traffic (100/s at peak); the design says 15/s (75/s). Immediate retries of the 429s add the rest | The design's numbers are explicit, and the shop's order rate after `n-AD` A (47/s against 98/s) is a big hidden penalty. Re-run the evidence tests after (Incident 2 pool pressure) |
| M9 | Client backoff with jitter changes nothing visible: retries are only delayed, not fewer. Checkout requests go from 206/s to 217/s | `n-AD` D, `n-CD` D | **Fix the simulator**: with backoff, fewer retries should land within the window (for example, fewer attempts while failures persist) | The design's immediate text, "request volume against checkout stops multiplying", cannot be seen |
| M10 | Idempotency keys change nothing visible: in the convoy there is no payment timeout, so there are no ambiguous payments. **Payments awaiting reconciliation** stays 0 before and after | `n-BA` D, `n-BD` D, `n-CC` D, `n-DD` D | **Change the design**: "checkout/payment mismatches stop growing" is only true where something creates them (a timeout); say it protects later retries | Nothing grows to stop |
| M11 | Restarting every 5 minutes with 2 GiB stays ahead of the leak (memory peaks at 90%) without visible capacity dips. After A, the shop looks like the best ending: 0.3% server errors, the provider's own 5% of checkouts | `n-DD` A and B | **Change the design**: the end nodes `n-DDA`/`n-DDB` are tiered Outage, but nothing an Outage would show is visible | Under the agreed rule ("say only what is visible"), the scheduled restarts and the leak belong to the final page and the score |
| M12 | The leak counts every request, retries and failed requests included. Incident 3 situations carry 1.5× Incident 2's requests, so 2 GiB replicas run out of memory sooner than the design says | `n-DD` (OOM at ~3.5 and ~8 min), `n-DB` (~7.5 min), `n-DB` A (4 OOMs within the verification window, where the design lists no leak issue) | **Fix the simulator through M1** and check again | With 25% slow calls, far fewer checkouts fail and retry, so traffic and the leak rate fall back toward the design's 347 s / 694 s |
| M13 | After the transaction-safe flow (A) in Incident 3, the leftover database faults no longer show: missing index, connection ceiling, legacy N+1. The pool is 25–27 of 40, availability p95 0.07 s, no rejections | `n-AC` A, `n-BD` A, `n-CB` A, `n-DA` A (design: Degraded) | **Change the design**: these become hidden costs, not visible degradation | Short transactions free about 25 pool connections at peak, which covers the slow availability query. This is consistent with the agreed rule; the tiers and verification texts should not promise visible trouble |
| M14 | Scaling PostgreSQL up causes 2 minutes of `db_unavailable` (8–14% of checkouts) during the switch | `n-B` C | **Change the design**: mention the short switchover in the immediate text | Realistic, and visible; the design does not mention it |

### The six mismatches the plan listed

1. **`n-AA` B, all checkouts fail** → M1, fix the simulator.
2. **`n-A` B, bursts and stale stock** → the bursts are confirmed. Every 5 minutes the cache hit ratio drops from 0.97 to about 0.86 for one 30-s reading, and sequential scans jump from 18/s to 80/s. In Incident 2 customers do not notice; in Incident 3 (`n-AB`) availability p95 jumps to 2.2 s at each refresh. Stale stock is M3, change the design.
3. **`n-A` C, rejections later** → no mismatch. The "later" text is about Incident 3. Right after the action, rejections are 8–19/s (1–2% of checkouts); in `n-AC` they reach 567/s, and "too many clients" is 31% of checkouts.
4. **8% against 5% provider errors** → M2, change the design.
5. **Lock waits per SKU** → M4, change the design.
6. **Lock wait time in `n-AA`** → no mismatch. The **Lock waits** panel shows only 0–2 sessions waiting at a time, because most requests fail at the pool first. **Lock wait time p95** shows 2.4 s in every Incident 3 situation, and Loki has "still waiting for ShareLock" lines (about 290 in 10 minutes). Point texts at the p95 panel.

## After the fixes

Second run on 2026-11-30, with the same method and seeds, after the changes below. All 190 tests pass (`npx vitest run`), including the evidence tests for every Incident 2 and 3 situation.

### What was done

| # | Done | Re-measured |
|---|---|---|
| M1 | **Simulator:** a quarter of primary payment calls are slow (`slowFraction` in `ProviderCondition`, `src/sim/contract.ts`; the recurrence secondary too) | The convoy still forms: 87% of checkouts fail in `n-AA`. After B, 77% fail (pool time-outs 68%, payment time-outs 8%) instead of 100%, and the breaker stays closed |
| M2 | **Design:** the provider returns 5% server errors | — |
| M3 | **Design:** revision note only. Stale stock stays a hidden cost | — |
| M4 | **Design:** "on the inventory table" instead of "per SKU" | — |
| M5 | **Simulator:** a request that finds no ready pod gets a 503 from the ingress (`error.type` `no_ready_pod`, with a log line), and clients retry it like any failure | A crash loop now reads as up to 100% server errors. `n-root` stays at 0.01%, because its two pods crash at different times |
| M6 | **Design:** the `n-C` A/C/D texts and the `n-CA`/`n-CC`/`n-CD` evidence say the leaking replicas crash every few minutes | After A, B or D in `n-CA`, `n-CC` or `n-CD`: 94–100% server errors |
| M7 | **Simulator:** each legacy lookup costs more database CPU (`inventorySelect` 2.6) | `n-B`: DB CPU 91%, 7–9% of checkouts fail (pool time-outs), checkout p95 2.4 s, close to `n-A` |
| M8 | **Design instead of the simulator:** with 15 checkouts/s, `n-A` became healthy. The design now states the simulator's 20/100 checkouts per second (`simulatorCheckoutRps`), and that the limit rejects about half of peak checkouts, more once clients retry the 429s | `n-A` D: 68% of checkout requests get a 429, 5% of all requests |
| M9 | **Simulator:** with backoff, a client retries 30% of failed requests instead of 70% (`backoffRetryProbability`) | `n-AD` D: checkout requests fall from 197/s to 134/s |
| M10 | **Design:** idempotency keys protect later retries; nothing changes on the dashboards yet | — |
| M11 | **Design:** `n-DDA` lists only the scheduled restarts under verification; the leak and the missing index stay in the recurrence list. Tier Outage → **Degraded** | `n-DD` A: 0.3% server errors, no OOM in 20 minutes |
| M12 | **Design note, no change:** the leak counts every request, retries included. In the Incident 3 convoy (about 25% more requests) 2 GiB replicas run out of memory about every 270 s instead of the design's 347 s. In Incident 2 (`n-D`) the first OOM comes at 6 minutes, as the design says | `n-DB` A and B: the four 2 GiB replicas, started together, run out of memory together inside the verification window. The leak is now in their verification list (major); tiers unchanged |
| M13 | **Design:** `n-ACA`, `n-CBA` (and `n-DAA`, merged into it) list nothing under verification; the database faults stay in the recurrence list. Tier Degraded → **Stable with debt** | 0.3% server errors; 5% of checkouts fail, the provider's own errors |
| M14 | **Design:** `n-B` C mentions the two-minute switchover | — |

All 64 end-node tiers follow the design's `localTierRule` again (checked by script). `ARCHITECTURE.md` follows the design JSON.

### What the second run showed

New since the first run:

- **`n-BD` A is no longer healthy.** With M7, the legacy N+1 uses nearly all database capacity at the peak. With the 15 s statement timeout and immediate retries, the backlog the convoy leaves behind never drains: 48% server errors, 90% of checkouts time out waiting for a connection, while the database sits at 54% CPU. The design keeps the tier (Degraded: the N+1 is major); the explanation now says what is visible.
- **Action B on all 16 situations: 73–88% of checkouts fail**, against 76–95% for the convoy endings tiered Outage. A 2 s cap halves how long a payment holds its locks, but the pool still cannot keep up at the peak. The design's B texts now say so; the tier stays Degraded, because the remaining fault is the bounded convoy. Payments awaiting reconciliation now climb after B (about 2,900 after 7 minutes in `n-AA`), as the design's "later" text says.
- **`n-DC` A and D** now show their crash loops as server errors: 13–34% within the verification window, up to 100% in the recurrence (design: Outage).

Everything else is as in the first run, except that crash loops now show as server errors.

### Live check after the fixes

On 2026-12-01, `npm run sim:audit:live` ran ten nodes through the lab's collector into Prometheus, Loki and Tempo: `n-root`, `n-B`, `n-C`, `n-AA`, `n-CA`, `n-CC`, `n-CD`, `n-AD`, and the end nodes `n-AAB` and `n-ADD`.

- **All 73 queries on the player dashboards return without error.** Every empty panel belongs to a feature that is off in that state (Redis, PgBouncer, index build) or to an event that did not happen (no payment time-outs outside `n-AAB`, no pool time-outs in Incident 1).
- **M5:** in the crash loops (`n-C`, `n-CA`, `n-CC`, `n-CD`), **Errors per second by type** shows `no_ready_pod` at 2,600–4,300/s and the server error share reaches 94–100%. Loki has the ingress line "no ready endpoints for service wintergear/shop-api: answered … request(s) with 503". The ingress counts as its own instance (`ingress`), but no player panel splits requests by instance.
- **M1:** in `n-AA`, only some payment spans take over 4 s, and checkouts with a payment inside the transaction are in Tempo. After `n-AAB`: `payment_timeout` at 15/s, about 1,000 payment time-out log lines, and no circuit breaker line (the breaker stays closed).
- **M7:** `n-B` shows 8% server errors, 175 pool time-outs/s and the legacy `SELECT inventory` spans.
- **M9:** after `n-ADD` (backoff), requests fall from 2,680/s to 2,250/s and the 429 share from 5.8% to 3.7%.
- **Branch C:** the convoy evidence is there, but only before the crash loop. In `n-CA`, 17 payment spans over 4 s inside a transaction fall in the first 4 minutes of the 5× peak and none come after; then the ingress answers everything with 503. A player must look back to the start of the incident. This is part of the branch C question in the plan.
- **Tempo search needs a large limit** to reach the earliest minutes of a run: with the default limit of 20–50 traces, a search can stop before it gets there.
- During a crash loop the ingress answers at once, so latency panels drop to almost 0.

**A tier is not what the player sees.** Degraded endings now range from 5% to 91% of checkouts failing. The visible verdict comes from Stage L's readings; the tier only ranks the faults that remain.

## Situations

Measured over 0–10 minutes (seed 42; seed 7 agrees unless noted). The panel is where the player reads it. ✓ = visible as the design says, ✗ = mismatch.

### Incident 1 — `n-root` (1× traffic)

| Claim | Panel | Measured | |
|---|---|---|---|
| Checkout p95/p99 slowly climb | Checkout latency p50 / p95 | p95 0.34 → 0.47 s over 10 min | ✓ (small) |
| 5xx become more common | Server error share | 0.01–0.02%, even at the OOM | ✗ M5 |
| Restarts become more common | Container restarts per pod, k8s events | Both pods OOM together about every 5 min (design: 370 s) | ✓ |
| Browsing stays mostly functional | Latency p95 by route | Products p95 under 0.2 s | ✓ |
| Heap grows monotonically, GC rises | Heap used vs limit; GC time | 45% → 100% of the limit in 5 min; GC about 1% | ✓ |
| OOM tied to the release label | Version per pod; Loki `k8s-events` | OOMKilled events on `new-leaky` pods | ✓ |
| Normal DB latency | Database operation latency p95 | All statements under 0.09 s | ✓ |

### Incident 2 (5× traffic)

| Situation | Claim | Panel | Measured | |
|---|---|---|---|---|
| `n-A` | Checkout slow and times out | Checkout latency; errors by type | p95 1.9–2.5 s; `pool_timeout` 1–7% of checkouts, growing | ✓ |
| | Slowest product pages about 2 s | Latency p95 by route | Products p95 1.2–2.2 s | ✓ |
| | Pool wait grows, payment normal | Wait for a connection p95; payment latency | 2.45 s, ~1,800 waiting; payment p95 0.28 s | ✓ |
| | Long scan, then pool.acquire; payment flat | Tempo | Availability spans, `pool.acquire` > 0.5 s and `SELECT reservations` > 50 ms all present | ✓ |
| | Seq scans about 5×, each no slower | Sequential vs index scans; DB operation latency | 585/s against 121/s at 1×; `SELECT reservations` p95 0.083 s in both | ✓ |
| | Moderate DB CPU; Seq Scan logs | Database CPU; Loki | 38–40%; "Seq Scan on reservations" lines | ✓ |
| `n-B` | Checkout latency rises steeply with cart size | Checkout latency | p95 0.32 s, as at 1× | ✗ M7 |
| | Huge query count per request | Queries per request (checkout) | p50 12.5, p95 19 (4.5 on the new release) | ✓ |
| | Index scans, not seq scans; DB CPU and pool rise | Scans; Database CPU; pool | Index on inventory 5,500/s, seq 0; CPU 47%; pool 27–33 of 40 | ✓ |
| | Legacy release tag, repeated SELECTs on inventory | Version per pod; Tempo | `legacy` pods; repeated `SELECT inventory` spans | ✓ |
| `n-C` | Connection failures on browse and checkout | Rejected connections; errors by type | 65 rejected/s; "too many clients" 6.7% of checkouts; 3.4% server errors | ✓ |
| | Postgres near 60; "too many clients already" | Backends vs maximum; Loki | 46–48 of 60 with rejections; both log lines present | ✓ |
| | Replicas look underutilized; memory trend rises in the background | CPU usage per pod; memory | CPU 0.7–1.0 core per pod (garbage collection near the limit); four pods OOM about every 2 min; seed 7 crash-loops to no traffic from 6.5 min | ✗ M6 |
| `n-D` | Unindexed backlog and heap growth / GC pressure | Scans; pool; GC time | Seq 585/s; `pool_timeout` 4–7% of checkouts; GC up to 13% on a pod | ✓ |
| | OOM within the peak window, later than at 512 MiB | Container restarts; memory | Both pods OOM about every 5.75 min (design: 347 s) | ✓ |
| | GC pressure and restarts in logs | Loki | "GC pressure" lines; OOMKilled events | ✓ |

### Incident 3 (5× traffic, primary provider slow)

**Shared by all 16** (BEGIN → UPDATE inventory → 4–6 s payment span → COMMIT; idle-in-transaction and lock wait time climb; pool pegged; DB CPU low or modest; lock and pool timeouts in logs). The table shows `n-AA`; the others match unless their own claims say otherwise.

| Claim | Panel | Measured | |
|---|---|---|---|
| Payment span 4–6 s inside the transaction | Tempo; payment call latency p95 | Payment spans > 4 s under `POST /api/checkout` beside `BEGIN`; payment p95 5.9 s | ✓ |
| Idle-in-transaction sessions climb | Sessions by state | 31–50 (3 at 1×) | ✓ |
| Lock wait time climbs | Lock wait time p95 | 2.4 s (0.2–0.4 s before Incident 3) | ✓ (the Lock waits panel shows only 0–2) |
| Pool in use pegged at the cap | Pool connections used vs size | 40 of 40 (90 of 90 at `n-AC`) | ✓ |
| DB CPU low / modest | Database CPU | 2.5–11% | ✓ |
| Lock / pool acquire timeouts in logs | Loki | "Timed out acquiring connection" thousands; "still waiting for ShareLock" about 290 per 10 min | ✓ |
| … per SKU | — | Per table only | ✗ M4 |
| Most requests across the shop fail (`n-AA`) | Server error share | 60% of all requests; 97% of checkouts (`pool_timeout`) | ✓ (more severe than the design's 25% slow calls would give: M1) |

| Situation | Own claims | Measured | |
|---|---|---|---|
| `n-AB` | Cache looks fine with periodic refresh spikes; seq scans still show | Hit ratio 0.95–0.97, drops to 0.82 at each refresh with availability p95 2.2 s; seq scans 0.7–2/s | ✓ |
| `n-AC` | "Too many clients": 2 × 45 > 60 | 567 rejected/s; backends 60 of 60; 31% of checkouts | ✓ |
| `n-AD` | 429s, immediate client retries | 429 is 5.6% of requests and 76% of checkouts; retries visible through `http.request.resend_count` | ✓ |
| `n-BA` | Few queries per checkout | 0.5–1 per checkout | ✓ |
| `n-BB` | Warm keys fast, cold keys N+1 | Hit ratio 0.95–0.97; repeated `SELECT inventory` spans | ✓ |
| `n-BC` | Bigger DB tier, the limit is locks | Maximum 150, 43 backends, CPU 3% | ✓ |
| `n-BD` | Lock waits last up to 15 s before aborting | Statement timeouts 0 (0.4/s elsewhere); lock wait p95 still 2.4 s, because requests give up at the 2 s pool timeout first | ✓ (15 s itself not visible) |
| `n-CA` | PgBouncer admits clients; heap rises, restarts far later than the convoy | 11 OOMs in the first 3 min; crash loop and no traffic from about 4 min | ✗ M6 |
| `n-CB`, `n-DA` | Heap flat, 2 replicas; unindexed reads add latency | Memory 48%; seq scans 44/s | ✓ |
| `n-CC` | max_connections 150, no refusals; replicas keep leaking | No rejections, but crash loop and no traffic from about 4 min | ✗ M6 |
| `n-CD` | 429s with 5xx; heap climbs on 4 replicas | 429 76% of checkouts; "too many clients" 275/s; 8–9 OOMs every 3 min, traffic down to a third by 10 min | ✗ M6 |
| `n-DB` | Refusals plus lock waits; heap grows slowly in 2 GiB | 447 rejected/s; memory 94% by 7 min, OOM at about 7.5 min | ✓ (M12: sooner than the design's 694 s) |
| `n-DC` | Fast availability reads; heap keeps growing | Index scans; OOM at about 9 min | ✓ |
| `n-DD` | Restarts every 5 min; restarts (OOM) far later than the convoy | RollingRestart every 5 min; but OOMs at about 3.5 and 8 min too | ✗ M12 |

Not checked: abandoned payment spans at a restart (`n-DD`), and per-SKU span counts in `n-B` ("span count scales with SKU count").

## Actions

Measured 4–7 minutes after the action (the design's verification window), seed 42; seed 7 agrees unless noted. "Later" is checked in the next incident's situation (Incidents 1 and 2) or in the recurrence (Incident 3). Failed checkouts exclude 402.

### Incident 1 — `n-root`

| Action | Measured after | Later | |
|---|---|---|---|
| A Patch the leak | Heap flat at 40%; one last OOM from the old pods in the first 2 min | `n-A` as designed | ✓ |
| B Roll back | Heap flat at 38% | `n-B`: no symptom (M7) | ✓ |
| C 4 replicas | Healthy at first; pods OOM again from about 6 min, 5 OOMs in 10–20 min | `n-C`: rejections ✓; crash loop (M6) | ✓ |
| D Memory 2 GiB | No OOM in 20 min (72% at 20 min) | `n-D` as designed | ✓ |

### Incident 2

| Action | Measured after | Later (Incident 3) | |
|---|---|---|---|
| `n-A` A Index | Healthy: 0.0% server errors, checkout p95 0.3 s | `n-AA` ✓ | ✓ |
| `n-A` B Cache | Healthy once warm (2 min); refresh dips every 5 min | `n-AB` ✓; stale stock M3 | ✓ / M3 |
| `n-A` C Pool 45 | Waits gone; 0.4–0.9% server errors from "too many clients" | `n-AC`: rejections dominate ✓ | ✓ |
| `n-A` D Rate limit | Admitted requests fast; 429 for 69% of checkouts (5.3% of requests) | `n-AD` ✓ | ✗ M8 |
| `n-B` A Batched hotfix | Unchanged, because nothing was failing | `n-BA` ✓ | M7 |
| `n-B` B Cache | Unchanged; refresh dips | `n-BB` ✓ | M7 |
| `n-B` C Bigger DB | 2 min of `db_unavailable` (8–14% of checkouts), then healthy | `n-BC` ✓ | M14 |
| `n-B` D SQL timeout 15 s | No change | `n-BD` ✓ | M7 |
| `n-C` A PgBouncer | Crash loop, no traffic from about 4 min to 20 min | `n-CA` ✗ M6 | ✗ M6 |
| `n-C` B Leak patch | Heap flat, 2 replicas; `pool_timeout` 7–10% of checkouts (missing index, as designed) | `n-CB` ✓ | ✓ |
| `n-C` C max_connections 150 | Crash loop, no traffic from about 4 min | `n-CC` ✗ M6 | ✗ M6 |
| `n-C` D Rate limit | 429 for 70% of checkouts, then crash loop from about 4 min | `n-CD` ✗ M6 | ✗ M6, M8 |
| `n-D` A Leak patch | Memory flat, back to 512 MiB; missing index left: `pool_timeout` 4–9% | `n-DA` ✓ | ✓ |
| `n-D` B 4 × 2 GiB | "Too many clients" 8% of checkouts; first OOMs at about 11 min | `n-DB` ✓ | ✓ |
| `n-D` C Index | DB side fast; OOM every ~5.75 min | `n-DC` ✓ | ✓ |
| `n-D` D Restart every 5 min | Restarts reclaim heap; missing index left (`pool_timeout` 5–8%) | `n-DD` ✓ (M12) | ✓ |

### Incident 3

The same actions behave the same way across the situations, so they are grouped. "Recurrence" is the last 30 minutes of the 2-hour run with both providers slow.

| Action | Situations | Measured 4–7 min | Recurrence | |
|---|---|---|---|---|
| A Transaction-safe flow | `n-AA`, `n-AB`, `n-AC`, `n-BA`, `n-BB`, `n-BC`, `n-BD`, `n-CB`, `n-DA` | Server errors 0.3%; checkouts failing 5% (the provider's own errors); checkout p95 5.9 s | Unchanged | ✓ (M2; M13 for `n-AC`, `n-BD`, `n-CB`, `n-DA`) |
| | `n-AD` | As above, but 429 for 70% of checkouts; orders 47/s instead of 98/s | Unchanged | ✓ / M8 |
| | `n-CA`, `n-CC`, `n-CD` | Crash loop, no traffic (design: Outage) | No traffic | ✗ M5, M6 |
| | `n-DB` | 11% of checkouts fail; 4 OOMs within the window | 5.4% failing, OOMs continue | ✗ M12 |
| | `n-DC` | 4.5% failing; OOM about every 6 min (design: Outage) | Traffic down to a third | ✓ |
| | `n-DD` | Looks like the best ending: 0.3% server errors, no OOM | Unchanged | ✗ M11 |
| B Timeout + breaker | all 16 | 100% of checkouts fail (breaker open); about 10% of all requests | Unchanged | ✗ M1 |
| C Fail over | `n-AA`, `n-AB`, `n-AC`, `n-BA`, `n-BB`, `n-BC` | Healthy (`n-AC`: "too many clients" 1–2% of checkouts) | Convoy returns: 96% of checkouts fail | ✓ |
| C Restore SQL timeout 2 s | `n-BD` | Still 97% failing | Unchanged | ✓ |
| C Leak patch | `n-CA`, `n-CC`, `n-CD`, `n-DB`, `n-DC`, `n-DD` | Convoy untouched: 97% failing | Unchanged | ✓ |
| C Index | `n-CB`, `n-DA` | Convoy untouched: 97% failing | Unchanged | ✓ |
| D 2 more replicas | `n-AA`, `n-BC` | 95% failing; `n-AA`: 472 rejected/s ("too many clients" 24% of checkouts) | Unchanged | ✓ |
| D Index | `n-AB` | Unchanged: 97% failing | Unchanged | ✓ |
| D Cap the pool | `n-AC` (45 → 24), `n-DB` (20 → 12) | Refusals stop (0/s, 48 of 60 connections); convoy remains, 96% failing | Unchanged | ✓ |
| D Backoff with jitter | `n-AD`, `n-CD` | No change in request volume (206 → 217 checkout requests/s); `n-CD` crash loop | Unchanged | ✗ M9 |
| D Idempotency keys | `n-BA`, `n-BD`, `n-CC`, `n-DD` | No visible change (nothing awaiting reconciliation before or after) | Unchanged | ✗ M10 |
| D Batched hotfix | `n-BB` | Unchanged: 97% failing | Unchanged | ✓ |
| D Fail over | `n-CB`, `n-DA` | 3–13% of checkouts fail (`pool_timeout`, missing index) | Convoy returns | ✓ |
| | `n-DC` | Healthy at first, then OOMs | Leak and convoy | ✓ |
| | `n-CA` | Crash loop | No traffic | ✗ M6 |

## Notes for Stage L (health snapshot)

- **No traffic is not health.** Since M5, a request that finds no ready pod counts as a 503; the snapshot should still read **Pods desired vs available**, which says why.
- **Read checkouts on their own.** After B in `n-AB`, 77% of checkouts fail but only 18% of all requests; after Incident 2 D, 68% of checkout requests get a 429 but only 5% of all requests.
- **Leave 402 declines out**, and allow for the provider's own failures: about 5% of checkouts after A.
- **Orders per second separates a working checkout from a busy one**, because retries inflate checkout requests. In the `n-AA` convoy, 201 checkout requests/s carry 26 authorized payments/s; after A, 106 requests/s carry 99.
- **The 0–2-minute window is messy everywhere** (the rollout and the backlog draining). Most actions settle by 4 minutes. The exceptions are the crash loops (M6), the leak cases that worsen later (`n-root` C, `n-D` B, `n-DB`, `n-DC`), and `n-BD` A, which never recovers.

## Limits

- **Situations start from fresh processes**, as the design's `stageStart` rule says; nothing carries over from the previous incident.
- **Kubernetes events during unread stretches are not counted**: the minutes before each recorded window, and the 9.5 minutes between recurrence readings. Recurrence OOM counts cover only the readings.
- **The live check took one reading per evidence text after 10 minutes** of the state. Panels were read at that moment, not over time. Four groups were run again when the machine was idle, because the first run lagged.
