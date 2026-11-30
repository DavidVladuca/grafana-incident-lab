# Grafana Incident Lab — Architecture and Incident Specification (v3)

> **Status:** implementation baseline, not an empirically validated system. This document is paired with `grafana_incident_tree_FINAL_ARCHITECTURE.json`. That JSON is the authoritative source for all 85 authored nodes, 18 state fields, four intermediary instances, diagnoses, complete action descriptions, and all 64 leaf assessments.

## Reading and maintaining this document

This is the repository's consolidated design baseline: product scope, learner progression, system architecture, all main decisions and terminal outcomes, and all four optional intermediary scenarios. It is not a claim that the simulator or telemetry stack has already been implemented. Keep `grafana_incident_tree_FINAL_ARCHITECTURE.json` alongside this document (or update this reference if the team relocates the file). The JSON is the machine-readable source of truth for node IDs, transitions, structured state, diagnoses and reference assessments. Do not implement scenario behavior by parsing this Markdown. If a deliberate scenario change is made, update the JSON and the relevant documentation together.

### Scope at a glance

| Stage | Authored main records | Meaning |
|---|---:|---|
| 0 | 1 | Incident 1 starting scenario (`n-root`) |
| 1 | 4 | Incident 2 entry scenarios after the first action |
| 2 | 16 | Incident 3 entry scenarios after the second action, including one alias |
| 3 | 64 | Final assessment records, including four aliases |
| Additional | 4 | Optional intermediary definitions after Incident 2 |

The 85 main records and four intermediary definitions are 89 authored records in total. Five main records are aliases, leaving 80 canonical main records after the authored merge (not a claim that every remaining state is unique across phases). There are 64 original three-action sequences and 84 complete action histories when optional intermediary choices are included. The four intermediaries can be reached through five two-action prefixes. A learner sees at most one intermediary, never an extra incident after Incident 3.

### Learner progression

```mermaid
flowchart TD
  I1[Incident 1: memory leak] --> D1[Investigate and diagnose]
  D1 --> A1[Select one of four actions]
  A1 --> I2[Incident 2: flash sale]
  I2 --> D2[Investigate and diagnose]
  D2 --> A2[Select one of four actions]
  A2 --> F{Authored intermediary for this state?}
  F -->|No| I3[Incident 3: payment slowdown]
  F -->|Yes| X[Optional follow-up: diagnose if needed]
  X --> Y[Continue or execute complete recovery playbook]
  Y --> I3
  I3 --> D3[Investigate and diagnose]
  D3 --> A3[Select one of four actions]
  A3 --> V[Verification and recurrence assessment]
  V --> END[Final debrief: health, customer impact, actual actions]
```

Each main incident uses the same learner interaction pattern: observe the report and shop behavior, investigate Grafana, select the diagnosis, receive feedback, select an action, and see the resulting behavior before progressing. A wrong or close diagnosis does not advance the main scenario. A correct diagnosis unlocks the remediation options. Preserve stable internal action IDs when shuffling their displayed order. The navbar displays a compact progress bar rather than incident counts or percentages; the exact weighting of stages and optional follow-ups is a UI implementation decision, not a settled numerical rule.

**Settled:** main graph, authored remedies, four follow-up locations, convergence destinations and persistent-state rules. **Provisional:** quantitative fault parameters, reference scoring thresholds, telemetry calibration and sprint-level scheduling. **Open:** confirmation from Ronald that synthetic telemetry is acceptable as the primary teaching approach.

The full node catalogue is in §13, terminal details in §14, diagnosis IDs and follow-up metadata in §15. These appendices are derived from the v3 JSON rather than new scenario designs.

## 1. Product and workflow

A 10-week educational incident investigation lab for two student developers, with simulated SomeShop and real Grafana-observable telemetry. The user sees an incident report and realistic shop reviews, interacts with the website, opens Grafana, reports a diagnosis using a hierarchical problem tree, receives **wrong / close (with hint) / correct** feedback, chooses among four predefined operational actions, and observes the consequences. For selected Incident 2 states an **optional** predefined intermediary may appear; a bad outcome can always remain bad. Three main incidents occur sequentially regardless of choice.

**No real customer payment processing, no code inspection by learner, no hand-editing deployment manifests.** Every repair is a prevalidated simulated operational action. Preexisting features may be enabled via flag. Choice ordering is shuffled per learner; stable action IDs are not changed.

### UI (retain existing chosen layout)

- Top navbar with centered compact Progress bar and Help/Guide; no numbered incidents, percentages, permanent left sidebar or footer.
- Left half: simulated SomeShop in a browser frame with compact SomeShop, Checkout, Payments tabs, all interactable and failure-aware.
- Right: incident description (with numbered facts), realistic scrollable User Reviews, Open Grafana action.
- Bottom Investigation panel with steps: observe/reproduce → inspect Grafana → identify root cause → report problem. Diagnosis and four repairs appear at the appropriate stage.
- Desktop first, one-screen design with scroll only inside bounded regions; responsive layout for narrow displays.

## 2. Exact main incident progression

**I1 — New release retains per-request objects.** At 15 checkout rps a 2×512-MiB fleet crashes after about 370 s in the reference leak model. Check memory/GC/restarts and distinguish symptoms from root cause. A patch, B rollback, C 2→4 replicas, D 512→2048 MiB. All A/B/C/D choices survive into I2. I1 C and D are temporary mitigations that pass the eight-minute NORMAL-traffic window, but do not fix the leak.

**I2 — Black Friday 5× (75 checkout rps).** Four major entry families: A unindexed new-release reservations scan, B legacy N+1, C database connection ceiling (with contributing unindexed query and active leak), D index + memory leak both relevant. There are four tailored recovery choices for each entry. Outcomes retain *all* state fields. Optional intermediary only on AB, AC, CB/DA, DC. If a diagnosis was already accepted, don't re-quiz the same cause.

**I3 — Shared primary payment provider slowdown.** At 75 rps the primary provider has 4–6 s slow tail on a quarter of its calls and ~5% HTTP 5xx; an external call held inside an inventory DB transaction triggers a lock convoy. All 16 stage-two entry states share this primary structural diagnosis, but contributing faults/costs vary. Choice A toggles a **prevalidated transaction-safe feature flag**, not a release rollout. Choice B uses payment timeout+breaker, C failover to secondary, D is state-specific remediation or mitigation. No intermediate after I3. Recur with both providers slow to expose failover-only strategies.

## 3. Exact main choices by stage

### Incident 1 (root)

| ID | Action | Next | Carries forward |
|---|---|---|---|
| A | Patch retained-request memory leak (safe hotfix) | `n-A` | release=new-safe; replicas=2; memory=512 MiB; leak=False |
| B | Roll back to previous stable release | `n-B` | release=legacy; replicas=2; memory=512 MiB; leak=False |
| C | Scale API from 2 to 4 replicas | `n-C` | release=new-leaky; replicas=4; memory=512 MiB; leak=True |
| D | Raise pod memory limit 512 MiB → 2 GiB | `n-D` | release=new-leaky; replicas=2; memory=2048 MiB; leak=True |

### Incident 2 (four entry families)

| Entry | Diagnosis | A → target | B → target | C → target | D → target |
|---|---|---|---|---|---|
| `n-A` | database.missing_index | `Create the missing composite index concurrently` → `n-AA` | `Add 5-minute Redis availability cache` → `n-AB` | `Raise per-replica DB pool 20 → 45` → `n-AC` | `Rate-limit checkout to 50 req/s` → `n-AD` |
| `n-B` | application.legacy_n_plus_one | `Deploy batched-availability hotfix to the legacy release` → `n-BA` | `Cache availability for 5 minutes` → `n-BB` | `Scale PostgreSQL up one tier` → `n-BC` | `Increase SQL statement timeout 2 s → 15 s` → `n-BD` |
| `n-C` | database.connection_ceiling | `Add PgBouncer in front of PostgreSQL` → `n-CA` | `Deploy the leak patch` → `n-CB` | `Raise PostgreSQL max_connections 60 → 150` → `n-CC` | `Rate-limit checkout to 50 req/s` → `n-CD` |
| `n-D` | application.memory_leak, database.missing_index | `Deploy the leak patch` → `n-CB` | `Scale to four 2-GiB API replicas` → `n-DB` | `Create the missing composite index concurrently` → `n-DC` | `Schedule rolling restart every 5 minutes` → `n-DD` |

### Incident 3 (all 16 entry states, 4 actions per state)

| Entry state | Existing fault summary | A (feature flag) | B (timeout/breaker) | C (failover or state-specific) | D (state-specific) |
|---|---|---|---|---|---|
| `AA` → `n-AA` | leak fixed indexed, 2 replicas, pool 20, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-AAA` | Add a 2 s payment timeout + circuit breaker → `n-AAB` | Fail over to the secondary payment provider → `n-AAC` | Add 2 more API replicas (2 → 4) → `n-AAD` |
| `AB` → `n-AB` | leak fixed no index, 2 replicas, pool 20, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-ABA` | Add a 2 s payment timeout + circuit breaker → `n-ABB` | Fail over to the secondary payment provider → `n-ABC` | Create the missing composite index concurrently → `n-ABD` |
| `AC` → `n-AC` | leak fixed no index, 2 replicas, pool 45, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-ACA` | Add a 2 s payment timeout + circuit breaker → `n-ACB` | Fail over to the secondary payment provider → `n-ACC` | Cap DB pool per replica 45 → 24 → `n-ACD` |
| `AD` → `n-AD` | leak fixed no index, 2 replicas, pool 20, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-ADA` | Add a 2 s payment timeout + circuit breaker → `n-ADB` | Fail over to the secondary payment provider → `n-ADC` | Enable client exponential backoff with jitter → `n-ADD` |
| `BA` → `n-BA` | leak fixed no index, 2 replicas, pool 20, release legacy-patched | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-BAA` | Add a 2 s payment timeout + circuit breaker → `n-BAB` | Fail over to the secondary payment provider → `n-BAC` | Add payment idempotency keys and stop retrying on ambiguous timeouts → `n-BAD` |
| `BB` → `n-BB` | leak fixed no index, 2 replicas, pool 20, release legacy | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-BBA` | Add a 2 s payment timeout + circuit breaker → `n-BBB` | Fail over to the secondary payment provider → `n-BBC` | Deploy the batched-availability hotfix to the legacy release → `n-BBD` |
| `BC` → `n-BC` | leak fixed no index, 2 replicas, pool 20, release legacy | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-BCA` | Add a 2 s payment timeout + circuit breaker → `n-BCB` | Fail over to the secondary payment provider → `n-BCC` | Add 2 more API replicas (2 → 4) → `n-BCD` |
| `BD` → `n-BD` | leak fixed no index, 2 replicas, pool 20, release legacy | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-BDA` | Add a 2 s payment timeout + circuit breaker → `n-BDB` | Restore SQL statement timeout 15 s → 2 s → `n-BDC` | Add payment idempotency keys and stop retrying on ambiguous timeouts → `n-BDD` |
| `CA` → `n-CA` | leak no index, 4 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-CAA` | Add a 2 s payment timeout + circuit breaker → `n-CAB` | Deploy the leak patch → `n-CAC` | Fail over to the secondary payment provider → `n-CAD` |
| `CB` → `n-CB` | leak fixed no index, 2 replicas, pool 20, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-CBA` | Add a 2 s payment timeout + circuit breaker → `n-CBB` | Create the missing composite index concurrently → `n-CBC` | Fail over to the secondary payment provider → `n-CBD` |
| `CC` → `n-CC` | leak no index, 4 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-CCA` | Add a 2 s payment timeout + circuit breaker → `n-CCB` | Deploy the leak patch → `n-CCC` | Add payment idempotency keys and stop retrying on ambiguous timeouts → `n-CCD` |
| `CD` → `n-CD` | leak no index, 4 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-CDA` | Add a 2 s payment timeout + circuit breaker → `n-CDB` | Deploy the leak patch → `n-CDC` | Enable client exponential backoff with jitter → `n-CDD` |
| `DA` → `n-CB` | leak fixed no index, 2 replicas, pool 20, release new-safe | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-CBA` | Add a 2 s payment timeout + circuit breaker → `n-CBB` | Create the missing composite index concurrently → `n-CBC` | Fail over to the secondary payment provider → `n-CBD` |
| `DB` → `n-DB` | leak no index, 4 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-DBA` | Add a 2 s payment timeout + circuit breaker → `n-DBB` | Deploy the leak patch → `n-DBC` | Cap DB pool per replica 20 → 12 → `n-DBD` |
| `DC` → `n-DC` | leak indexed, 2 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-DCA` | Add a 2 s payment timeout + circuit breaker → `n-DCB` | Deploy the leak patch → `n-DCC` | Fail over to the secondary payment provider → `n-DCD` |
| `DD` → `n-DD` | leak no index, 2 replicas, pool 20, release new-leaky | Enable prevalidated transaction-safe checkout flow (feature flag) → `n-DDA` | Add a 2 s payment timeout + circuit breaker → `n-DDB` | Deploy the leak patch → `n-DDC` | Add payment idempotency keys and stop retrying on ambiguous timeouts → `n-DDD` |

## 4. Exactly four optional intermediaries (after Incident 2 only)

They are not compulsory and are not added everywhere. There is at most **one** per session. A `continue` action preserves the original bad state; the successful repair is an explicitly authored checked playbook, never an accidental two-fix side effect.

| Intermediary | Reached after | Primary diagnosis | Continue | Explicit repair | Repair next state |
|---|---|---|---|---|---|
| `f2-AB` | `n-AB` | cache.ttl_stampede | `n-AB` | Retire the naïve cache and create the missing composite index | `n-AA` |
| `f2-AC` | `n-AC` | database.connection_ceiling | `n-AC` | Right-size DB pools and create the missing composite index | `n-AA` |
| `f2-CB` | `n-CB` | database.missing_index | `n-CB` | Create the missing composite index concurrently | `n-AA` |
| `f2-DC` | `n-DC` | application.memory_leak | `n-DC` | Deploy the memory-leak patch | `n-AA` |

### f2-AB — Five-minute availability cache expires in a burst

**Why added:** A stampede is a real new fault. Removing caching alone would expose the unfixed SQL bottleneck; a complete production recovery deliberately includes both corrections.

**Symptoms:** The cache initially improves checkouts, then popular entries expire simultaneously. The DB sees a burst of availability queries; shoppers may see stale stock data.

**Evidence in Grafana:** Sawtooth cache hit ratio, synchronized miss spikes every ~5 minutes, rising database query throughput and checkout p95 around expiry; traces show cache miss followed by unindexed availability scan.

**Diagnosis behavior:** Primary intermediary diagnosis: synchronized TTL expiry/cache stampede. Missing index is real secondary and gets CLOSE feedback, not WRONG. Recovery playbook explicitly fixes both defects.

**Choices:** Keep the naïve cache and accept its recurring risks → n-AB (keeps debt); **Retire the naïve cache and create the missing composite index** → n-AA.

**Effects:** Two explicit operations in one checked recovery playbook: (1) create the reservations(sku,status) composite index concurrently; (2) retire the stale synchronized-TTL availability cache. Cache stampede and stale availability disappear AND the underlying unindexed query is repaired. Effective state converges to n-AA.

### f2-AC — Oversized DB pools exceed the PostgreSQL connection ceiling

**Why added:** Shrinking the pool alone fixes DB connection refusals but leaves an overloaded unindexed query. This complete recovery playbook fixes both causes while remaining an explicit optional choice.

**Symptoms:** During the 5× sale, checkout hits intermittent database connection refusals. The configured maximum of 2 × 45 pooled connections exceeds the server cap of 60, and the workload reaches it.

**Evidence in Grafana:** PostgreSQL established connections approach 60, pool acquisition/connection errors rise; application logs contain “too many clients already”.

**Diagnosis behavior:** Connection ceiling is the proximate cause; query saturation from the missing index contributes to connection occupancy. Both the pool limit and index are addressed in the optional complete recovery playbook.

**Choices:** Continue with unresolved database connection failures → n-AC (keeps debt); **Right-size DB pools and create the missing composite index** → n-AA.

**Effects:** Two explicit operations in one checked recovery playbook: (1) reduce pools from 45 to 20 per replica (40 possible total, under DB max 60); (2) add the reservations(sku,status) composite index concurrently, removing the query-driven demand spike. Both the connection ceiling and the original query bottleneck recover; effective state converges to n-AA.

### f2-CB — Memory is fixed, but checkout remains slow under Black Friday load

**Why added:** Lets different earlier repairs (C→B and D→A) converge on the same state and then repair the remaining independent bottleneck.

**Symptoms:** The leak patch stabilized heap and restored the base deployment; however, availability lookups are still slow at fivefold traffic.

**Evidence in Grafana:** Heap stabilizes and restarts cease; availability traces still show sequential scans and long database spans, with pool wait increasing.

**Diagnosis behavior:** If the session decision history already contains database.missing_index as a correctly identified primary cause (e.g., initial n-D tie on route D→A), skip re-diagnosis and show verification of the still-unindexed query. Otherwise request the diagnosis.

**Choices:** Accept the slower checkout and proceed → n-CB (keeps debt); **Create the missing composite index concurrently** → n-AA.

**Effects:** Create the composite index on reservations(sku,status) concurrently and verify that availability scans become efficient. The new-safe release and all other settings are unchanged; state matches n-AA.

### f2-DC — The index is fixed, but the original memory leak is still active

**Why added:** Teaches that resolving one of two concurrent faults does not resolve the other; optional patch converges to an existing efficient state.

**Symptoms:** Availability reads have become fast after index creation, yet checkout heap and GC time keep climbing during continued traffic.

**Evidence in Grafana:** DB availability spans become short after indexing, while process heap continues rising and GC pauses lengthen; the original defect was never removed.

**Diagnosis behavior:** Use the existing diagnosis catalog. Wrong is only appropriate for a fault absent from the current state. A true symptom or secondary fault receives close feedback, not a false negative.

**Choices:** Keep the index fix and proceed with the leak → n-DC (keeps debt); **Deploy the memory-leak patch** → n-AA.

**Effects:** Deploy the known leak patch, restoring the default rollout manifest (2 replicas, 512 MiB each). Preserve the previously built reservations index, as required by rollout rules. This yields the same effective state as n-AA.

## 5. State model — authoritative 18 fields

- `memoryLeak`: retained request objects active
- `release`: new-leaky | new-safe | legacy | legacy-patched
- `replicas`: API replica count
- `memoryMiB`: per-replica memory limit
- `indexPresent`: reservations(sku,status) index exists
- `poolPerReplica`: max DB connections in each API pool
- `postgresMaxConnections`: PostgreSQL max_connections limit
- `pgBouncer`: transaction pooling layer enabled
- `dbSize`: standard/large DB tier
- `cache`: none/naive-5min
- `admissionRps`: optional checkout admission cap
- `clientBackoff`: retry backoff and jitter
- `sqlTimeoutSec`: PostgreSQL statement timeout, NOT payment-call timeout
- `restartEveryMin`: cron-style rolling restart cadence
- `paymentFlow`: inside-transaction/short-transaction
- `paymentGuard`: none/timeout+breaker
- `paymentIdempotency`: order-keyed payment intent deduplication
- `paymentProvider`: primary/secondary mock provider

### Persistence / merge / rollout rules

- I1 leak hotfix, rollback and legacy batched-query deployment are release rollouts. They reapply baseline manifest **2 replicas / 512 MiB**, but preserve DB/index/pool/cache/cron/other infrastructure configuration.
- I3 prevalidated transaction-safe payment flag changes only `paymentFlow=short-transaction` and `paymentIdempotency=true`. It **does not reset** replicas, memory, cron, cache, pool, index or database tier. The memory leak remains if previously unfixed.
- A transition may merge only when all behaviorally relevant state fields are equal. `n-DA → n-CB` is a valid equivalence. Four intermediary complete repair playbooks converge to `n-AA` based on exact 18-field equality.
- Track session history separately from effective state. A learner can reach `n-AAA` after C→B→(build index)→A without ever choosing A in Incident 1; the debrief must show **C, B, intermediate index, A**.
- All late scenario event injections share the same baseline load and provider fault for fairness. No unseen changes to query timing/heap are allowed between equivalent states.

## 6. Reference numerical fault model (HYPOTHETICAL, not measured)

| Parameter | Reference seed | Why |
|---|---|---|
| Normal checkout offered rate | 15 rps | Initial leak is observable in minutes |
| Flash-sale rate | 75 rps | Exactly 5× normal; 50-rps rate limit sheds real customers |
| Retained memory | 0.15 MiB / admitted checkout / replica | Determines leakage time after routing |
| Baseline process heap | 96 MiB | Subtract from replica memory headroom |
| API memory limits | 512 MiB baseline / 2048 MiB scaled | Configured memory headroom |
| DB availability capacity | 55 rps unindexed / 120 rps indexed | I2 bottleneck at 75, healthy at 15 |
| Legacy N+1 capacity | 40 rps standard / 80 rps large DB | I2 legacy rollback regression and tier-up mitigation |
| Unindexed hold during overload | 0.9 s / DB connection | Allows high connection demand under slow scans |
| Provider degradation | 4–6 s slow tail on 25% of calls, 5% HTTP 5xx | I3 common external trigger |
| Cache TTL | 300 s synchronized | Visible in 7-minute verification |
| I1/I2/I3 verification | 480s / 420s / 420s | Repeatable investigation and post-fix checks |
| Recurrence replay | 7200 virtual seconds | Tests leaks / stampedes / failover |

### Derived leak time-to-limit with these seeds (no restart/backoff effects)

| Case | Seconds to modeled OOM |
|---|---:|
| incident1_2x512_15rps | 369.8 |
| incident1_4x512_15rps | 739.6 |
| incident1_2x2048_15rps | 1735.1 |
| incident2_2x512_75rps | 74.0 |
| incident2_4x512_75rps | 147.9 |
| incident2_2x2048_75rps | 347.0 |
| incident2_4x2048_75rps | 694.0 |

Do NOT interpret these values as measured production behavior. They are a **deterministic design seed** that allows us to check causal consistency. Replace after calibrating the implementation. Leak timing restarts from the configured baseline at a new scenario window because the story may jump months; the release bug and persistent settings still remain.

## 7. Diagnosis catalog and feedback rules

Use `designMeta.diagnosisDefinitions` (stable ID→label, kind), plus `nodes[stage].diagnosis`. Accept any ID in `primaryIds` as correct. If it is present as a real contributor, symptom or trigger, mark CLOSE and provide scenario-specific evidence. If absent, mark WRONG. Intermediary `f2-CB` skips duplicate index diagnosis when already found; `f2-DC` is a failed verification of the original known leak, not another quiz. Shuffle option order by seed, never reassign IDs.

## 8. Deterministic local scoring AND honest end-to-end experience

Score local cascade amplification separately from provider baseline. V=7-min verification at 5×; R=2-hour virtual recurrence. For each residual fault derive severity (0 none / 1 minor / 2 major / 3 critical), then: `Outage` if V-critical; else `Degraded` if V-major or R-critical; else `Stable with debt` if R-major or >2 R-minor; else `Resilient`.

**Customer impact must be separate:** primary provider still returns 5% 5xx plus 4–6 s slow tails on a quarter of its calls. Include payment success and pending outcomes, checkout p95/p99, and rate-limited legitimate requests. A local `Resilient` tier is NOT full checkout availability. Final debrief also records diagnosis attempts, temporary downtime, previous decision costs, retries, and outstanding debt.

**Reference scores are computed from explicit state/fault rules, NOT Grafana readings.** They are reproducible test vectors but not validated measurements. Fix thresholds based on the running simulator and user testing before public launch.

### All 64 canonical full paths and resulting modeled final outcomes

| Main choices | Resolved final node | Modeled local tier | Old authored tier | Difference? |
|---|---|---|---|---|
| `AAA` | `n-AAA` | Resilient | Resilient | Same |
| `AAB` | `n-AAB` | Degraded | Degraded | Same |
| `AAC` | `n-AAC` | Degraded | Degraded | Same |
| `AAD` | `n-AAD` | Outage | Outage | Same |
| `ABA` | `n-ABA` | Degraded | Stable with debt | Changed |
| `ABB` | `n-ABB` | Degraded | Degraded | Same |
| `ABC` | `n-ABC` | Degraded | Degraded | Same |
| `ABD` | `n-ABD` | Outage | Outage | Same |
| `ACA` | `n-ACA` | Stable with debt | Degraded | Changed |
| `ACB` | `n-ACB` | Degraded | Degraded | Same |
| `ACC` | `n-ACC` | Degraded | Degraded | Same |
| `ACD` | `n-ACD` | Outage | Outage | Same |
| `ADA` | `n-ADA` | Degraded | Stable with debt | Changed |
| `ADB` | `n-ADB` | Degraded | Degraded | Same |
| `ADC` | `n-ADC` | Degraded | Degraded | Same |
| `ADD` | `n-ADD` | Outage | Outage | Same |
| `BAA` | `n-BAA` | Stable with debt | Stable with debt | Same |
| `BAB` | `n-BAB` | Degraded | Degraded | Same |
| `BAC` | `n-BAC` | Degraded | Degraded | Same |
| `BAD` | `n-BAD` | Outage | Outage | Same |
| `BBA` | `n-BBA` | Degraded | Stable with debt | Changed |
| `BBB` | `n-BBB` | Degraded | Degraded | Same |
| `BBC` | `n-BBC` | Degraded | Degraded | Same |
| `BBD` | `n-BBD` | Outage | Outage | Same |
| `BCA` | `n-BCA` | Stable with debt | Degraded | Changed |
| `BCB` | `n-BCB` | Degraded | Degraded | Same |
| `BCC` | `n-BCC` | Degraded | Degraded | Same |
| `BCD` | `n-BCD` | Outage | Outage | Same |
| `BDA` | `n-BDA` | Degraded | Degraded | Same |
| `BDB` | `n-BDB` | Degraded | Degraded | Same |
| `BDC` | `n-BDC` | Outage | Outage | Same |
| `BDD` | `n-BDD` | Outage | Outage | Same |
| `CAA` | `n-CAA` | Outage | Degraded | Changed |
| `CAB` | `n-CAB` | Outage | Degraded | Changed |
| `CAC` | `n-CAC` | Outage | Outage | Same |
| `CAD` | `n-CAD` | Outage | Degraded | Changed |
| `CBA` | `n-CBA` | Stable with debt | Degraded | Changed |
| `CBB` | `n-CBB` | Degraded | Degraded | Same |
| `CBC` | `n-CBC` | Outage | Outage | Same |
| `CBD` | `n-CBD` | Degraded | Degraded | Same |
| `CCA` | `n-CCA` | Outage | Degraded | Changed |
| `CCB` | `n-CCB` | Outage | Degraded | Changed |
| `CCC` | `n-CCC` | Outage | Outage | Same |
| `CCD` | `n-CCD` | Outage | Outage | Same |
| `CDA` | `n-CDA` | Outage | Degraded | Changed |
| `CDB` | `n-CDB` | Outage | Degraded | Changed |
| `CDC` | `n-CDC` | Outage | Outage | Same |
| `CDD` | `n-CDD` | Outage | Outage | Same |
| `DAA` | `n-CBA` | Stable with debt | Degraded | Changed |
| `DAB` | `n-CBB` | Degraded | Degraded | Same |
| `DAC` | `n-CBC` | Outage | Outage | Same |
| `DAD` | `n-CBD` | Degraded | Degraded | Same |
| `DBA` | `n-DBA` | Degraded | Degraded | Same |
| `DBB` | `n-DBB` | Degraded | Degraded | Same |
| `DBC` | `n-DBC` | Outage | Outage | Same |
| `DBD` | `n-DBD` | Outage | Outage | Same |
| `DCA` | `n-DCA` | Outage | Degraded | Changed |
| `DCB` | `n-DCB` | Outage | Degraded | Changed |
| `DCC` | `n-DCC` | Outage | Outage | Same |
| `DCD` | `n-DCD` | Outage | Degraded | Changed |
| `DDA` | `n-DDA` | Degraded | Degraded | Same |
| `DDB` | `n-DDB` | Outage | Degraded | Changed |
| `DDC` | `n-DDC` | Outage | Outage | Same |
| `DDD` | `n-DDD` | Outage | Outage | Same |

### Exactly 84 completed histories including sparse intermediary choices

There are 11 two-action prefixes without an intermediary (11×4=44 terminals) and 5 prefixes with a two-choice intermediary (5×2×4=40 terminals), **84** completed histories. All 64 original 'continue' / no-intermediary histories remain. The additional 20 are just four reusable intermediary definitions applied to five eligible prefixes, not 20 new nodes or distinct deployments.

## 9. Implementation architecture (10-week project)

```mermaid
flowchart TD
  UI[React / SomeShop + investigation UI] --> CTRL[Session orchestrator + 18-field state]
  CTRL --> EV[Seeded request-event and fault engine]
  EV --> SHOP[Same events power simulated website]
  EV --> OTEL[OpenTelemetry OTLP exporter]
  OTEL --> LGTM[Collector / Prometheus / Loki / Tempo]
  LGTM --> GRAF[Grafana dashboards, logs, traces]
  CTRL --> SCORE[Verification + recurrence + debrief]
```

**No need for a full real PostgreSQL/PgBouncer/Redis cluster for every path.** A small deterministic model creates the shop effects and the actual OTLP signals ingested by the Grafana stack. Real database integration can be a stretch goal to validate particularly interesting failure mechanics. All requests and traces are fictional; never expose real personal identifiers or payment data.

**State machine interfaces (illustrative):**

```typescript
type EffectiveState = { memoryLeak: boolean; release: 'new-leaky'|'new-safe'|'legacy'|'legacy-patched'; replicas: number; memoryMiB: number; indexPresent: boolean; poolPerReplica: number; postgresMaxConnections: number; pgBouncer: boolean; dbSize: 'standard'|'large'; cache: 'none'|'naive-5min'; admissionRps: number|null; clientBackoff: boolean; sqlTimeoutSec: number; restartEveryMin: number|null; paymentFlow: 'inside-transaction'|'short-transaction'; paymentGuard: 'none'|'timeout+breaker'; paymentIdempotency: boolean; paymentProvider: 'primary'|'secondary' };
type Session = { runId: string; seed: string; stage: 0|1|2|3; effectiveState: EffectiveState; events: SessionEvent[]; offeredLoadRps: number; virtualTimeSec: number };
// applyAction(state, actionId) returns a NEW typed state; verify(state, phase, seed) drives both shop and OTel events.
```

**Work plan:** Week 1 schema/tests and parameter calibration; weeks 2–4 event engine+OpenTelemetry+Grafana and one complete Incident1; weeks 5–6 remaining main incidents and sparse follow-ups; week 7 diagnosis + scoring + real history; weeks 8–10 playtesting, fidelity fixes, UI/accessibility and demonstrations. Treat this as a prioritization proposal rather than a promise.

## 10. Acceptance tests before calling this implementation ready

1. 85 original nodes / 64 main routes / four optional intermediaries / 84 total reference action histories.
2. All four optional intermediaries expose the correct primary diagnoses, no wrong labels for actually present faults, and exactly two options each (continue / complete recovery playbook).
3. `n-DA` and `n-CB` merge; `f2-*` repair destinations match `n-AA` in all 18 fields; `continue` preserves input state.
4. I3 A flag preserves preexisting replica, memory, leak, cache, DB and cron state in all 16 branches, including the six previously reset-leak leaves.
5. Normal/leak timing matches the parameters and is observable in metric time series and trace context. Same state+seed always reproduces exact outcomes.
6. Same request events drive both SomeShop error/latency and Grafana metrics/logs/traces; run_id isolation is verified.
7. Actual decision history after convergence is correctly shown; canonical path text is not presented as learner history.
8. Payment-provider external 5xx and 4–6 s slow-tail persists even in local Resilient cases.
9. 50-rps admission rejects about half of peak checkouts (the simulator offers about 100/s) and is penalized; cache expiry after 300s affects the seven-minute verification.
10. No scenario declares itself production-validated until observed telemetry and learner testing confirm it.

## 11. External implementation references

- Grafana OpenTelemetry local development image: https://grafana.com/docs/opentelemetry/docker-lgtm/
- Grafana OTLP ingestion overview: https://grafana.com/docs/opentelemetry/ingest/
- PostgreSQL statement timeout semantics: https://www.postgresql.org/docs/current/runtime-config-client.html

## 12. Open validation questions (not blockers for first vertical slice)

- Tune synthetic query-capacity, leak rate, concurrent-connection model and payment failures by observation so provided traces are useful rather than contrived.
- Confirm whether the final local tier names are intuitive when the provider itself fails, possibly display 'Local resilience: Resilient' and a separate 'Payment provider: Degraded'.
- Define how many full-recovery playbook steps should be displayed to learners so it is clear that one option commits two explicit operations.
- Agree with Ronald whether reproducible synthetic telemetry is acceptable as the primary teaching implementation; use a small real-data reference if necessary.

## 13. Complete main decision-node catalogue (21 authored records)

This section reproduces the scenario, evidence, diagnoses and immediate/later action effects from the v3 JSON. States are expressed as **differences from the initial state** below: start from the complete baseline and replace only the listed fields. Omitted fields equal the baseline. These are configuration snapshots, not instructions to reset the runtime state. The alias `n-DA` is retained for reference; resolve it to `n-CB` for runtime navigation.

### Initial effective state (`n-root`)

```json
{
  "memoryLeak": true,
  "release": "new-leaky",
  "replicas": 2,
  "memoryMiB": 512,
  "indexPresent": false,
  "poolPerReplica": 20,
  "postgresMaxConnections": 60,
  "pgBouncer": false,
  "dbSize": "standard",
  "cache": "none",
  "admissionRps": null,
  "clientBackoff": false,
  "sqlTimeoutSec": 2,
  "restartEveryMin": null,
  "paymentFlow": "inside-transaction",
  "paymentGuard": "none",
  "paymentIdempotency": false,
  "paymentProvider": "primary"
}
```

### `n-root` — Release regression — checkout memory grows until restart
**Main incident:** 1. **Canonical node:** `n-root`.

**Configuration relative to initial state:** No differences.

**Symptoms:** After deploy, checkout p95/p99 slowly climb; 5xx and process restarts become more common over several minutes. Browsing can remain mostly functional.

**Root cause:** Application / Code → Retained request objects / memory leak introduced in the new release.

**Secondary causes / symptoms:** Infrastructure → pod restarts and memory-limit pressure are real symptoms; Database → pool waits may rise as requests slow, but neither explains the growing heap.

**Grafana evidence:** Metrics: process heap used increases monotonically after traffic, GC duration rises, container restarts/OOMs. Traces: checkout spans grow longer near restart. Logs: OOM or restart messages tied to release label; normal DB latency in comparison.

**Primary diagnosis IDs:** `application.memory_leak`.  
**Close / present secondary IDs:** `infrastructure.replica_churn`, `database.pool_wait`.  
**Triggers:** None.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Patch retained-request memory leak (safe hotfix) | Heap stops growing; OOM/restarts stop after the rollout. | New release stays live; its availability query on reservations(sku,status) still lacks an index and may struggle at 5× traffic. | `n-A` |
| B — Roll back to previous stable release | Leak disappears quickly; availability returns after rollout. | Legacy release performs an N+1 availability check against the indexed inventory table under load. Different bottleneck in Incident 2; it never touches the unindexed reservations query. | `n-B` |
| C — Scale API from 2 to 4 replicas | More total memory and capacity postpone the crash; some requests recover. | Each replica retains objects. Four connection pools (4 × 20 = 80) exceed PostgreSQL max_connections 60 during the sale; cost increases. | `n-C` |
| D — Raise pod memory limit 512 MiB → 2 GiB | Restart threshold moves further away; the site appears stable for longer. | The leak is still active. High traffic accelerates heap growth, raises GC overhead and increases cost. | `n-D` |

### `n-A` — Flash sale: missing index saturates query capacity
**Main incident:** 2. **Canonical node:** `n-A`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`

**Symptoms:** Checkout is slow and times out; most product pages stay quick, but the slowest wait about 2 s too. Connection-pool wait grows while payment latency remains normal.

**Root cause:** Database → Missing composite index on reservations(sku, status) for availability checks.

**Secondary causes / symptoms:** Database → pool saturation and slow query execution are observable effects of the missing index. Traffic is the trigger, not the actionable defect.

**Grafana evidence:** Traces: db.availability_check performs a long scan, then pool.acquire wait; payment span stays flat. Metrics: sequential scan count about 5× higher (each lookup is no slower than before the sale), pool wait high; moderate DB CPU. Logs: slow SELECT with sequential scan, no index usage.

**Primary diagnosis IDs:** `database.missing_index`.  
**Close / present secondary IDs:** `database.pool_wait`, `database.query_saturation`, `traffic.spike`.  
**Triggers:** `traffic.spike`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Create the missing composite index concurrently | Availability queries become short; checkout throughput recovers. | Leak already fixed; database query plan now efficient. Payment transaction boundaries remain a hidden risk. | `n-AA` |
| B — Add 5-minute Redis availability cache | Warm-cache checkouts become fast; pool wait falls. | TTL expiry causes synchronized misses, and stock availability can become stale. | `n-AB`; optional `f2-AB` |
| C — Raise per-replica DB pool 20 → 45 | Some pool acquisition waits shorten initially. | 2 × 45 connection demand exceeds DB cap 60; DB rejection and payment-induced pool holds can become dominant. | `n-AC`; optional `f2-AC` |
| D — Rate-limit checkout to 50 req/s | Protects DB against some excess demand and lowers timeouts for admitted requests. | 429s lose good requests and eager client retries can amplify load when payments slow. | `n-AD` |

### `n-B` — Flash sale: rollback revives a legacy N+1 query
**Main incident:** 2. **Canonical node:** `n-B`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`

**Symptoms:** Checkout latency rises steeply with number of cart items; DB query count per request is huge while application memory stays healthy.

**Root cause:** Application / Code → Legacy N+1 availability query in the rolled-back release (per-SKU lookups against the indexed inventory table).

**Secondary causes / symptoms:** Database → query throughput and connection occupancy are real but follow from the repeated queries. The missing reservations index is NOT involved: the legacy release never queries that table.

**Grafana evidence:** Traces: dozens of repeated, individually fast availability spans per checkout; span count scales with SKU count. Metrics: queries/request jumps, DB CPU and pool usage rise, index scans (not seq scans). Logs: legacy release tag and repeated SELECTs on inventory.

**Primary diagnosis IDs:** `application.legacy_n_plus_one`.  
**Close / present secondary IDs:** `database.pool_wait`, `database.query_saturation`, `traffic.spike`.  
**Triggers:** `traffic.spike`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Deploy batched-availability hotfix to the legacy release | One batched query replaces the dozens of per-SKU lookups; queries per checkout drop sharply. | Stays on the legacy line: no leak and no unindexed reservations query, but also none of the new release's features. The rollout re-applies the default manifest. | `n-BA` |
| B — Cache availability for 5 minutes | Query count falls for popular SKUs; latency improves when cache is warm. | Legacy N+1 remains on cold keys; synchronized expiration causes a stampede and stale stock. | `n-BB` |
| C — Scale PostgreSQL up one tier | After a switchover of about two minutes with failed database connections, a faster DB with higher max_connections (60 → 150) absorbs the extra query volume. | N+1 remains; DB cost increases, and the provider slowdown still creates lock and pool pressure. | `n-BC` |
| D — Increase SQL statement timeout 2 s → 15 s | Fewer queries are killed prematurely; some requests complete. | Long-running N+1 queries occupy connections longer and queue behind slow payment transactions. | `n-BD` |

### `n-C` — Flash sale: replicas exceed PostgreSQL connection ceiling
**Main incident:** 2. **Canonical node:** `n-C`.

**Configuration relative to initial state:** `replicas=4`

**Symptoms:** After traffic rises, both browsing and checkout show intermittent connection failures, and the four leaking 512 MiB replicas run out of memory every few minutes at this traffic.

**Root cause:** Database → Excessive DB connections / connection ceiling (4 replica pools × 20 > PostgreSQL cap 60).

**Secondary causes / symptoms:** Database → missing composite index materially increases query duration and connection occupancy, contributing to the 60-connection ceiling. Application memory leak remains active and will produce crashes during the peak window. The connection ceiling is the PROXIMATE diagnosis; missing index is a true contributing diagnosis (CLOSE).

**Grafana evidence:** Postgres metrics: active/attempted connections near limit 60. Logs: “too many clients already”. Traces: failed pool acquire/connect, no long SQL span on rejected requests. API memory climbs to the limit and pods are OOM-killed every ~2.5 minutes; while no pod is ready, the ingress answers 503.

**Primary diagnosis IDs:** `database.connection_ceiling`.  
**Close / present secondary IDs:** `application.memory_leak`, `database.missing_index`, `database.pool_wait`, `database.query_saturation`, `traffic.spike`.  
**Triggers:** `traffic.spike`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Add PgBouncer in front of PostgreSQL | Client connections are multiplexed and 'too many clients' errors stop, but the four leaking replicas now take all the traffic and crash every few minutes; restarts can cascade into minutes with no ready pod. | Transactions still pin server connections, so long payment transactions can exhaust the server pool later. The leak and the 4-replica cost persist. | `n-CA` |
| B — Deploy the leak patch | Heap stabilizes. The rollout re-applies the default manifest, so the emergency 4-replica scale-out reverts to 2 and 2 × 20 = 40 connections fit under the cap of 60. | Converges with D→A: leak-free default fleet; the reservations index is still missing. | `n-CB`; optional `f2-CB` |
| C — Raise PostgreSQL max_connections 60 → 150 | Database accepts the larger API connection demand, but the four leaking replicas now take all the traffic and crash every few minutes; restarts can cascade into minutes with no ready pod. | High connection/infra cost; original app leak remains and long payment transactions can occupy more connections. | `n-CC` |
| D — Rate-limit checkout to 50 req/s | Reduces peak simultaneous DB connections; some requests recover until the leaking replicas crash again, every few minutes. | 429 retry amplification and application memory growth persist. | `n-CD` |

### `n-D` — Flash sale: leak in a larger heap, plus the missing index, both bind
**Main incident:** 2. **Canonical node:** `n-D`.

**Configuration relative to initial state:** `memoryMiB=2048`

**Symptoms:** At 5× traffic, both the unindexed availability-query backlog and renewed heap growth/GC pressure are observable; with 2 GiB per replica, an active leak can still reach OOM within the peak verification window. The larger heap delays the crash compared with 512 MiB AT THE SAME TRAFFIC, not necessarily compared with Incident 1 at 1×.

**Root cause:** TIE — either diagnosis unlocks the actions: (1) Application / Code → Retained request objects / memory leak (5× load accelerates heap growth even with 2 GiB), or (2) Database → Missing composite index on reservations(sku, status) (5× load exposes unindexed availability reads). The other is recorded as a true secondary.

**Secondary causes / symptoms:** Infrastructure → the larger memory limit only delays the crash; Database → pool waits are symptoms of slow reads and long requests.

**Grafana evidence:** Metrics: retained heap and GC time grow with request count; restarts/OOM occur later than in Incident 1. Traces: long availability seq-scan spans on reservations plus broad latency growth. Logs: slow SELECTs with no index use; GC pressure and process restarts.

**Primary diagnosis IDs:** `application.memory_leak`, `database.missing_index`.  
**Close / present secondary IDs:** `database.pool_wait`, `database.query_saturation`, `traffic.spike`.  
**Triggers:** `traffic.spike`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Deploy the leak patch | Memory stabilizes. The rollout re-applies the default manifest, so the 2 GiB limit returns to 512 MiB and cost drops. | Converges with C→B: leak-free default fleet; the reservations index is still missing. | `n-DA` → `n-CB`; optional `f2-CB` |
| B — Scale to four 2-GiB API replicas | More headroom delays crashes under steady load. | 4 × pool20 exceeds DB connection ceiling. Leak persists at much higher infrastructure cost. | `n-DB` |
| C — Create the missing composite index concurrently | Availability reads become short; the DB-side slowdown at 5× disappears. | The leak is still active in a 2 GiB heap: it keeps accelerating GC and will return as the main problem during longer runs. | `n-DC`; optional `f2-DC` |
| D — Schedule rolling restart every 5 minutes | Reclaims heap regularly; keeps some replicas up. | Recurring capacity dips and connection churn; root leak remains; payment degradation can coincide with restarts. | `n-DD` |

### `n-AA` — Provider slowdown pins an inventory lock — healthy index
**Main incident:** 3. **Canonical node:** `n-AA`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`

**Symptoms:** The index is in place and queries are quick, yet most requests across the whole shop fail waiting for a database connection. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: idle-in-transaction connections and lock wait time climb, pool in-use pegged at the cap, DB CPU low. Logs: lock/pool acquire timeouts.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-AAA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-AAB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-AAC` |
| D — Add 2 more API replicas (2 → 4) | More requests can be accepted briefly. | More replicas pin more transactions; 4 × 20 = 80 connections exceeds max_connections 60. The same hot-row lock still serializes checkouts; cost rises. | `n-AAD` |

### `n-AB` — Provider slowdown pins an inventory lock — behind a naive cache
**Main incident:** 3. **Canonical node:** `n-AB`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `cache="naive-5min"`

**Symptoms:** Cached availability looks fine, but checkouts on hot SKUs queue; periodic refresh spikes add noise. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Cache → synchronized 5-minute expiry (stampede risk) and stale availability; Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans. Cache hit ratio high with periodic synchronized refresh bursts.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `database.missing_index`, `cache.ttl_stampede`, `cache.stale_availability`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-ABA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-ABB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-ABC` |
| D — Create the missing composite index concurrently | Availability reads become short. | Payment spans (4–6 s) dwarf the query time; locks and pool holds continue. | `n-ABD` |

### `n-AC` — Provider slowdown pins locks — oversized pools also hit the DB cap
**Main incident:** 3. **Canonical node:** `n-AC`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `poolPerReplica=45`

**Symptoms:** Besides lock waits, new connections are refused ('too many clients') because 2 × 45 pooled connections exceed max_connections 60. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → connection ceiling (2 × 45 = 90 > 60) is a consequence of connections held across payment; Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Postgres connections near 60; 'too many clients already' alongside idle-in-transaction sessions. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `database.missing_index`, `database.connection_ceiling`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-ACA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-ACB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-ACC` |
| D — Cap DB pool per replica 45 → 24 | Connection refusals stop (2 × 24 = 48 ≤ 60). | Fewer connections are available to transactions held across payment, so pool waits start earlier and the lock convoy remains. | `n-ACD` |

### `n-AD` — Provider slowdown pins locks — 429s and instant retries
**Main incident:** 3. **Canonical node:** `n-AD`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`

**Symptoms:** Many requests get 429 from the 50 req/s limit while admitted checkouts queue; clients retry immediately. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Traffic / Resilience → 50 req/s rate limit below real capacity, and immediate client retries (retry storm); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans. 429 counter climbing and immediate client retries visible in request logs.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `database.missing_index`, `traffic.rate_limit_below_capacity`, `traffic.retry_storm`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-ADA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-ADB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-ADC` |
| D — Enable client exponential backoff with jitter | The retry storm is damped; request volume against checkout stops multiplying. | Does not shorten transaction holds; checkouts on hot SKUs still queue behind payment. | `n-ADD` |

### `n-BA` — Provider slowdown pins locks — N+1 already fixed on legacy
**Main incident:** 3. **Canonical node:** `n-BA`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`

**Symptoms:** Queries per checkout are low, yet popular-SKU checkouts queue behind long payment calls. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: idle-in-transaction connections and lock wait time climb, pool in-use pegged at the cap, DB CPU low. Logs: lock/pool acquire timeouts.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-BAA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-BAB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-BAC` |
| D — Add payment idempotency keys and stop retrying on ambiguous timeouts | Future retries can no longer create duplicate authorizations. Nothing changes on the dashboards yet: without a payment timeout there are no ambiguous payments to reconcile. | Does not shorten lock holds: the transaction still wraps the provider call and the convoy continues. | `n-BAD` |

### `n-BB` — Provider slowdown pins locks — cache over a legacy N+1
**Main incident:** 3. **Canonical node:** `n-BB`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `cache="naive-5min"`

**Symptoms:** Warm keys are fast, cold keys still show N+1 bursts; checkouts stall behind payment holds. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → legacy N+1 availability queries (real, short next to payment spans); Cache → synchronized 5-minute expiry (stampede risk) and stale availability; Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Repeated availability spans per checkout remain, each short next to the payment span. Cache hit ratio high with periodic synchronized refresh bursts.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.legacy_n_plus_one`, `cache.ttl_stampede`, `cache.stale_availability`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-BBA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-BBB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-BBC` |
| D — Deploy the batched-availability hotfix to the legacy release | Queries per checkout fall sharply. | Payment still holds locks inside the transaction, so the convoy continues. | `n-BBD` |

### `n-BC` — Provider slowdown pins locks — bigger DB, same locks
**Main incident:** 3. **Canonical node:** `n-BC`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `postgresMaxConnections=150`; `dbSize="large"`

**Symptoms:** The larger DB tier absorbs query load, but the limit is locks, not CPU: checkouts queue. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → legacy N+1 availability queries (real, short next to payment spans); Database → the larger tier does not help: locks, not CPU, are the limit; Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Repeated availability spans per checkout remain, each short next to the payment span.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.legacy_n_plus_one`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-BCA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-BCB` |
| C — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-BCC` |
| D — Add 2 more API replicas (2 → 4) | More requests can be accepted briefly. | More replicas pin more transactions; 4 × 20 = 80 connections fits under max_connections 150. The same hot-row lock still serializes checkouts; cost rises. | `n-BCD` |

### `n-BD` — Provider slowdown pins locks — 15 s statement timeout
**Main incident:** 3. **Canonical node:** `n-BD`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `sqlTimeoutSec=15`

**Symptoms:** Lock waits and idle-in-transaction sessions last up to 15 s before statements abort; N+1 queries compete for connections. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → legacy N+1 availability queries (real, short next to payment spans); Application / Code → overly permissive 15 s query timeout lets lock waiters hang; Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Repeated availability spans per checkout remain, each short next to the payment span.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.legacy_n_plus_one`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-BDA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-BDB` |
| C — Restore SQL statement timeout 15 s → 2 s | Lock waiters abort after 2 s instead of hanging. | Errors rise instead of hangs; the holds themselves still last 4–6 s and checkouts on hot SKUs fail. | `n-BDC` |
| D — Add payment idempotency keys and stop retrying on ambiguous timeouts | Future retries can no longer create duplicate authorizations. Nothing changes on the dashboards yet: without a payment timeout there are no ambiguous payments to reconcile. | Does not shorten lock holds: the transaction still wraps the provider call and the convoy continues. | `n-BDD` |

### `n-CA` — Provider slowdown pins locks — PgBouncer pinned by transactions
**Main incident:** 3. **Canonical node:** `n-CA`.

**Configuration relative to initial state:** `replicas=4`; `pgBouncer=true`

**Symptoms:** PgBouncer admits clients, but transactions pin server connections during payment; the 4 leaking replicas keep crashing. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → PgBouncer multiplexing does not help: payment transactions pin server connections; Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. The four 512 MiB replicas are OOM-killed every few minutes; restarts can cascade into minutes with no ready pod (503 from the ingress). Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `database.missing_index`, `database.connection_ceiling`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-CAA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-CAB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-CAC` |
| D — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-CAD` |

### `n-CB` — Provider slowdown pins locks — leak fixed, index still missing
**Main incident:** 3. **Canonical node:** `n-CB`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`

**Symptoms:** Heap is flat and the fleet is back to 2 replicas, but checkouts queue; unindexed availability reads add moderate latency. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `database.missing_index`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-CBA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-CBB` |
| C — Create the missing composite index concurrently | Availability reads become short. | Payment spans (4–6 s) dwarf the query time; locks and pool holds continue. | `n-CBC` |
| D — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-CBD` |

### `n-CC` — Provider slowdown pins locks — raised connection cap hides refusals
**Main incident:** 3. **Canonical node:** `n-CC`.

**Configuration relative to initial state:** `replicas=4`; `postgresMaxConnections=150`

**Symptoms:** No refusals thanks to max_connections 150, but pool occupancy is high, locks queue checkouts, and 4 replicas keep leaking. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. The four 512 MiB replicas are OOM-killed every few minutes; restarts can cascade into minutes with no ready pod (503 from the ingress). Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `database.missing_index`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-CCA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-CCB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-CCC` |
| D — Add payment idempotency keys and stop retrying on ambiguous timeouts | Future retries can no longer create duplicate authorizations. Nothing changes on the dashboards yet: without a payment timeout there are no ambiguous payments to reconcile. | Does not shorten lock holds: the transaction still wraps the provider call and the convoy continues. | `n-CCD` |

### `n-CD` — Provider slowdown pins locks — rate limit over a leaking fleet
**Main incident:** 3. **Canonical node:** `n-CD`.

**Configuration relative to initial state:** `replicas=4`; `admissionRps=50`

**Symptoms:** 429s mix with 5xx while admitted checkouts queue; the 4 leaking replicas keep crashing and clients retry immediately. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → connection ceiling (4 × 20 = 80 > 60) is a consequence of connections held across payment; Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Traffic / Resilience → 50 req/s rate limit below real capacity, and immediate client retries (retry storm); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. The four 512 MiB replicas are OOM-killed every few minutes; restarts can cascade into minutes with no ready pod (503 from the ingress). Postgres connections near 60; 'too many clients already' alongside idle-in-transaction sessions. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans. 429 counter climbing and immediate client retries visible in request logs.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `database.missing_index`, `database.connection_ceiling`, `traffic.rate_limit_below_capacity`, `traffic.retry_storm`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-CDA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-CDB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-CDC` |
| D — Enable client exponential backoff with jitter | The retry storm is damped; request volume against checkout stops multiplying. | Does not shorten transaction holds; checkouts on hot SKUs still queue behind payment. | `n-CDD` |

### `n-DA` — Provider slowdown pins locks — leak fixed, index still missing
**Main incident:** 3. **Canonical node:** `n-CB`.

**Configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`

**Symptoms:** Heap is flat and memory is back to 512 MiB, but checkouts queue; unindexed availability reads add moderate latency. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `database.missing_index`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-DAA` → `n-CBA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-DAB` → `n-CBB` |
| C — Create the missing composite index concurrently | Availability reads become short. | Payment spans (4–6 s) dwarf the query time; locks and pool holds continue. | `n-DAC` → `n-CBC` |
| D — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-DAD` → `n-CBD` |

### `n-DB` — Provider slowdown pins locks — four big replicas hit the DB cap
**Main incident:** 3. **Canonical node:** `n-DB`.

**Configuration relative to initial state:** `replicas=4`; `memoryMiB=2048`

**Symptoms:** Connection refusals plus lock waits; heap grows slowly in 2 GiB replicas and checkout is stalled. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → connection ceiling (4 × 20 = 80 > 60) is a consequence of connections held across payment; Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Heap/GC still trends upward on the replicas, but restarts are far later than the convoy. Postgres connections near 60; 'too many clients already' alongside idle-in-transaction sessions. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `database.missing_index`, `database.connection_ceiling`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-DBA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-DBB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-DBC` |
| D — Cap DB pool per replica 20 → 12 | Connection refusals stop (4 × 12 = 48 ≤ 60). | Fewer connections are available to transactions held across payment, so pool waits start earlier and the lock convoy remains. | `n-DBD` |

### `n-DC` — Provider slowdown pins locks — index built, leak still active
**Main incident:** 3. **Canonical node:** `n-DC`.

**Configuration relative to initial state:** `memoryMiB=2048`; `indexPresent=true`

**Symptoms:** Availability reads are fast, but checkouts queue behind payment and the heap keeps growing. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Heap/GC still trends upward on the replicas, but restarts are far later than the convoy.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-DCA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-DCB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-DCC` |
| D — Fail over to the secondary payment provider | Authorization time drops while the secondary is healthy, so lock holds shrink and errors fall. | Higher fees; the call is still inside the DB transaction, so the next slow provider (the secondary included) repeats the cascade. | `n-DCD` |

### `n-DD` — Provider slowdown pins locks — scheduled restarts abort payments
**Main incident:** 3. **Canonical node:** `n-DD`.

**Configuration relative to initial state:** `memoryMiB=2048`; `restartEveryMin=5`

**Symptoms:** Replicas restart every 5 minutes; in-flight payments abort mid-call and checkouts queue between restarts. Provider traces now last 4–6 s under sustained high traffic.

**Root cause:** Application / Code → External call inside DB transaction (payment authorization holds a DB transaction, the inventory row lock and a pooled connection while the provider responds). The slow provider is the trigger and has no local fix; this is the earliest-binding actionable defect in this path.

**Secondary causes / symptoms:** Application / Code → the memory leak is still active (real, but slower than the lock convoy); Database → missing index on reservations(sku, status) slows availability reads (real, the same costly unindexed scan; its effect on END-TO-END checkout can be masked by longer payment lock waits); Infrastructure → 5-minute restarts cause replica churn and abort in-flight payments (ambiguous outcomes); Database → long-held row locks and pool exhaustion are consequences; External Dependencies → provider latency/5xx is the trigger (no local fix); latent defects: missing circuit breaker/timeout and non-idempotent payment retries.

**Grafana evidence:** Traces: BEGIN → UPDATE inventory → payment span 4–6 s nested inside the transaction → COMMIT. Metrics: lock wait time and idle-in-transaction connections on the inventory table climb, pool in-use pegged at the cap, DB CPU modest. Logs: lock/pool acquire timeouts. Heap/GC still trends upward on the replicas, but restarts are far later than the convoy. Availability spans still show seq scans on reservations (costly SQL scans whose contribution may be hidden by 4–6 s payment spans), costly SQL scans whose contribution may be hidden by 4–6 s payment spans. Restart markers every 5 minutes with abandoned payment spans.

**Primary diagnosis IDs:** `application.payment_in_transaction`.  
**Close / present secondary IDs:** `database.long_held_locks`, `database.pool_wait`, `payment.provider_degradation`, `payment.missing_guard`, `application.memory_leak`, `infrastructure.replica_churn`, `database.missing_index`, `payment.nonidempotent_retry`.  
**Triggers:** `payment.provider_degradation`.  
**Wrong example IDs:** `cache.redis_outage`.

| Action | Immediate effect | Persistent / later consequence | Target |
|---|---|---|---|
| A — Enable prevalidated transaction-safe checkout flow (feature flag) | Enable the pre-tested Reserve → authorize → confirm flow: release the DB transaction and inventory row lock before the external payment call, reducing DB lock and pool occupancy. External provider 4–6 s latency / 5xx still exists. | Order-keyed payment intents make payment retries idempotent. This flag is NOT a deployment; it preserves existing replicas, memory limits, database/index/cache settings and any active memory leak. No payment timeout or circuit breaker is added. | `n-DDA` |
| B — Add a 2 s payment timeout + circuit breaker | Slow payment calls fail after at most 2 s and release their locks sooner; about 8% of checkouts now fail with a payment timeout. The breaker rarely opens: only about 30% of calls fail, under its 50% threshold. | The call still sits inside the DB transaction: at the peak the pool still cannot keep up, so most checkouts still time out waiting for a connection, and ambiguous timeouts need idempotency or reconciliation. | `n-DDB` |
| C — Deploy the leak patch | Heap stops growing; no more leak-driven OOMs. The rollout also reverts manual scaling/limits to 2 × 512 MiB. | Payment still holds locks inside the transaction, so the lock convoy is untouched. | `n-DDC` |
| D — Add payment idempotency keys and stop retrying on ambiguous timeouts | Future retries can no longer create duplicate authorizations. Nothing changes on the dashboards yet: without a payment timeout there are no ambiguous payments to reconcile. | Does not shorten lock holds: the transaction still wraps the provider call and the convoy continues. | `n-DDD` |

## 14. Complete terminal-node catalogue (64 authored records)

All terminal records are assessments, not additional playable incidents. For each canonical action history, the table in §8 gives the resolved node and tier. The catalogue below adds the actual final configuration changes and the authored verification (V) and recurrence (R) residual faults. A final configuration can also be reached through a different action history after an intermediary; never infer the learner history from the record ID.

Severity codes: 1 = minor, 2 = major, 3 = critical. No listed issue means no modeled *local* issue at the given threshold, not that the external provider is healthy. All classifications remain reference predictions.

### `n-AAA` — Resilient
**Canonical record:** `n-AAA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** No modeled local issues.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-AAB` — Degraded
**Canonical record:** `n-AAB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-AAC` — Degraded
**Canonical record:** `n-AAC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-AAD` — Outage
**Canonical record:** `n-AAD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `replicas=4`; `indexPresent=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ABA` — Degraded
**Canonical record:** `n-ABA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `cache="naive-5min"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `database.missing_index_masked_by_cache` (severity 1) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index_masked_by_cache` (severity 2) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ABB` — Degraded
**Canonical record:** `n-ABB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `cache="naive-5min"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_masked_by_cache` (severity 1) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_masked_by_cache` (severity 2) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ABC` — Degraded
**Canonical record:** `n-ABC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `cache="naive-5min"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_masked_by_cache` (severity 1) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_masked_by_cache` (severity 2) — Cache masks the SQL bottleneck except at synchronized TTL expiry.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ABD` — Outage
**Canonical record:** `n-ABD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`; `cache="naive-5min"`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ACA` — Stable with debt
**Canonical record:** `n-ACA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `poolPerReplica=45`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** Nothing shows in the simulator: with short transactions the pool absorbs the remaining database faults, which stay in the recurrence run

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 68 exceeds server max 60.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ACB` — Degraded
**Canonical record:** `n-ACB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `poolPerReplica=45`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 90 exceeds server max 60.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 90 exceeds server max 60.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ACC` — Degraded
**Canonical record:** `n-ACC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `poolPerReplica=45`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 68 exceeds server max 60.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 68 exceeds server max 60.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ACD` — Outage
**Canonical record:** `n-ACD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `poolPerReplica=24`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ADA` — Degraded
**Canonical record:** `n-ADA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ADB` — Degraded
**Canonical record:** `n-ADB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ADC` — Degraded
**Canonical record:** `n-ADC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-ADD` — Outage
**Canonical record:** `n-ADD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`; `clientBackoff=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

### `n-BAA` — Stable with debt
**Canonical record:** `n-BAA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** No modeled local issues.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `application.legacy_feature_debt` (severity 1) — Older release with batched availability is still missing newer features.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BAB` — Degraded
**Canonical record:** `n-BAB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_feature_debt` (severity 1) — Older release with batched availability is still missing newer features.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BAC` — Degraded
**Canonical record:** `n-BAC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_feature_debt` (severity 1) — Older release with batched availability is still missing newer features.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BAD` — Outage
**Canonical record:** `n-BAD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`; `paymentIdempotency=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `application.legacy_feature_debt` (severity 1) — Older release with batched availability is still missing newer features.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BBA` — Degraded
**Canonical record:** `n-BBA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `cache="naive-5min"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.legacy_n_plus_one_masked_by_cache` (severity 1) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `application.legacy_n_plus_one_masked_by_cache` (severity 2) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BBB` — Degraded
**Canonical record:** `n-BBB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `cache="naive-5min"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_masked_by_cache` (severity 1) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_masked_by_cache` (severity 2) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BBC` — Degraded
**Canonical record:** `n-BBC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `cache="naive-5min"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_masked_by_cache` (severity 1) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_masked_by_cache` (severity 2) — Cache masks repeated queries until misses; no N+1 fix deployed.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BBD` — Outage
**Canonical record:** `n-BBD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy-patched"`; `cache="naive-5min"`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_feature_debt` (severity 1) — Older release with batched availability is still missing newer features.; `cache.ttl_stampede` (severity 2) — Synchronized five-minute expiry occurs within the seven-minute verification window; may expose stale availability.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BCA` — Stable with debt
**Canonical record:** `n-BCA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `postgresMaxConnections=150`; `dbSize="large"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.legacy_n_plus_one_scaled_db` (severity 1) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `application.legacy_n_plus_one_scaled_db` (severity 2) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.; `cost.large_database` (severity 1) — Tier-up increases cost even if it increases throughput.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BCB` — Degraded
**Canonical record:** `n-BCB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `postgresMaxConnections=150`; `dbSize="large"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 1) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 2) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.; `cost.large_database` (severity 1) — Tier-up increases cost even if it increases throughput.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BCC` — Degraded
**Canonical record:** `n-BCC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `postgresMaxConnections=150`; `dbSize="large"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 1) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 2) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.; `cost.large_database` (severity 1) — Tier-up increases cost even if it increases throughput.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BCD` — Outage
**Canonical record:** `n-BCD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `replicas=4`; `postgresMaxConnections=150`; `dbSize="large"`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 1) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one_scaled_db` (severity 2) — DB tier-up increases seeded N+1 capacity to 80 rps: enough at peak, but still redundant-query and cost debt.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `cost.large_database` (severity 1) — Tier-up increases cost even if it increases throughput.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BDA` — Degraded
**Canonical record:** `n-BDA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `sqlTimeoutSec=15`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps. With the 15 s statement timeout and immediate client retries the backlog left by the convoy never drains: about 90% of checkouts keep timing out waiting for a connection.; `database.long_sql_timeout` (severity 1) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `database.long_sql_timeout` (severity 2) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BDB` — Degraded
**Canonical record:** `n-BDB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `sqlTimeoutSec=15`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `database.long_sql_timeout` (severity 1) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `database.long_sql_timeout` (severity 2) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BDC` — Outage
**Canonical record:** `n-BDC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-BDD` — Outage
**Canonical record:** `n-BDD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="legacy"`; `sqlTimeoutSec=15`; `paymentIdempotency=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `database.long_sql_timeout` (severity 1) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `application.legacy_n_plus_one` (severity 2) — Legacy N+1 capacity is seeded at 40 rps, below peak 75 rps.; `database.long_sql_timeout` (severity 2) — Expensive SQL remains active longer; timeout does not apply to external HTTP payment calls.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CAA` — Outage
**Canonical record:** `n-CAA`. **Final configuration relative to initial state:** `replicas=4`; `pgBouncer=true`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 1) — Pooling limits server connections but long transactions can still occupy server slots.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 2) — Pooling limits server connections but long transactions can still occupy server slots.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CAB` — Outage
**Canonical record:** `n-CAB`. **Final configuration relative to initial state:** `replicas=4`; `pgBouncer=true`; `paymentGuard="timeout+breaker"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 1) — Pooling limits server connections but long transactions can still occupy server slots.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 2) — Pooling limits server connections but long transactions can still occupy server slots.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CAC` — Outage
**Canonical record:** `n-CAC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `pgBouncer=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CAD` — Outage
**Canonical record:** `n-CAD`. **Final configuration relative to initial state:** `replicas=4`; `pgBouncer=true`; `paymentProvider="secondary"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 1) — Pooling limits server connections but long transactions can still occupy server slots.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.pgbouncer_long_transaction_occupancy` (severity 2) — Pooling limits server connections but long transactions can still occupy server slots.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CBA` — Stable with debt
**Canonical record:** `n-CBA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** Nothing shows in the simulator: with short transactions the pool absorbs the remaining database faults, which stay in the recurrence run

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CBB` — Degraded
**Canonical record:** `n-CBB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CBC` — Outage
**Canonical record:** `n-CBC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CBD` — Degraded
**Canonical record:** `n-CBD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CCA` — Outage
**Canonical record:** `n-CCA`. **Final configuration relative to initial state:** `replicas=4`; `postgresMaxConnections=150`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CCB` — Outage
**Canonical record:** `n-CCB`. **Final configuration relative to initial state:** `replicas=4`; `postgresMaxConnections=150`; `paymentGuard="timeout+breaker"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CCC` — Outage
**Canonical record:** `n-CCC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `postgresMaxConnections=150`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CCD` — Outage
**Canonical record:** `n-CCD`. **Final configuration relative to initial state:** `replicas=4`; `postgresMaxConnections=150`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~147.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 147.9 s (reference estimate).

### `n-CDA` — Outage
**Canonical record:** `n-CDA`. **Final configuration relative to initial state:** `replicas=4`; `admissionRps=50`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 221.9 s (reference estimate).

### `n-CDB` — Outage
**Canonical record:** `n-CDB`. **Final configuration relative to initial state:** `replicas=4`; `admissionRps=50`; `paymentGuard="timeout+breaker"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 221.9 s (reference estimate).

### `n-CDC` — Outage
**Canonical record:** `n-CDC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `admissionRps=50`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-CDD` — Outage
**Canonical record:** `n-CDD`. **Final configuration relative to initial state:** `replicas=4`; `admissionRps=50`; `clientBackoff=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 1) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~221.9s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_under_shedding` (severity 2) — Index absent; rate limit may contain DB load but drops genuine customer requests.; `traffic.rejected_good_checkouts` (severity 2) — Admission limit rejects about half of real checkout demand at the peak, and more once clients retry the 429s immediately.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.

**Modeled OOM time:** 221.9 s (reference estimate).

### `n-DAA` — Stable with debt
**Canonical record:** `n-CBA`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** Nothing shows in the simulator: with short transactions the pool absorbs the remaining database faults, which stay in the recurrence run

**Recurrence (R):** `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DAB` — Degraded
**Canonical record:** `n-CBB`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DAC` — Outage
**Canonical record:** `n-CBC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DAD` — Degraded
**Canonical record:** `n-CBD`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `paymentProvider="secondary"`

**Verification (V):** `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.

**Recurrence (R):** `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DBA` — Degraded
**Canonical record:** `n-DBA`. **Final configuration relative to initial state:** `replicas=4`; `memoryMiB=2048`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 2) — The four 2 GiB replicas still leak. Started together, they run out of memory together, about every 8–10 minutes at this traffic, and the shop answers 503 for a short while each time.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~694.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 68 exceeds server max 60.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 694.0 s (reference estimate).

### `n-DBB` — Degraded
**Canonical record:** `n-DBB`. **Final configuration relative to initial state:** `replicas=4`; `memoryMiB=2048`; `paymentGuard="timeout+breaker"`

**Verification (V):** `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.; `application.memory_leak` (severity 2) — The four 2 GiB replicas still leak. Started together, they run out of memory together, about every 8–10 minutes at this traffic, and the shop answers 503 for a short while each time.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~694.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `database.connection_ceiling` (severity 2) — Seeded concurrent connection demand 80 exceeds server max 60.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 694.0 s (reference estimate).

### `n-DBC` — Outage
**Canonical record:** `n-DBC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DBD` — Outage
**Canonical record:** `n-DBD`. **Final configuration relative to initial state:** `replicas=4`; `memoryMiB=2048`; `poolPerReplica=12`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~694.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `cost.extra_replicas` (severity 1) — More replicas raise cost without necessarily repairing root cause.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 694.0 s (reference estimate).

### `n-DCA` — Outage
**Canonical record:** `n-DCA`. **Final configuration relative to initial state:** `memoryMiB=2048`; `indexPresent=true`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

### `n-DCB` — Outage
**Canonical record:** `n-DCB`. **Final configuration relative to initial state:** `memoryMiB=2048`; `indexPresent=true`; `paymentGuard="timeout+breaker"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

### `n-DCC` — Outage
**Canonical record:** `n-DCC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `indexPresent=true`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DCD` — Outage
**Canonical record:** `n-DCD`. **Final configuration relative to initial state:** `memoryMiB=2048`; `indexPresent=true`; `paymentProvider="secondary"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.failover_only` (severity 1) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.failover_only` (severity 3) — Secondary provider healthy in verification, also slow in recurrence; transaction-bound external call persists.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

### `n-DDA` — Degraded
**Canonical record:** `n-DDA`. **Final configuration relative to initial state:** `memoryMiB=2048`; `restartEveryMin=5`; `paymentFlow="short-transaction"`; `paymentIdempotency=true`

**Verification (V):** `infrastructure.scheduled_restarts` (severity 1) — Periodic restart causes capacity dips and connection churn.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.no_guard_after_split` (severity 1) — DB lock convoy eliminated, but external provider calls can still be slow or fail.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `infrastructure.scheduled_restarts` (severity 2) — Periodic restart causes capacity dips and connection churn.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

### `n-DDB` — Outage
**Canonical record:** `n-DDB`. **Final configuration relative to initial state:** `memoryMiB=2048`; `restartEveryMin=5`; `paymentGuard="timeout+breaker"`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `infrastructure.scheduled_restarts` (severity 1) — Periodic restart causes capacity dips and connection churn.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.bounded_lock_convoy` (severity 2) — Two-second timeout bounds but does not eliminate DB lock hold; provider can time out ambiguously.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index` (severity 2) — Offered 75 rps is above seeded 55 rps unindexed-query capacity.; `infrastructure.scheduled_restarts` (severity 2) — Periodic restart causes capacity dips and connection churn.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

### `n-DDC` — Outage
**Canonical record:** `n-DDC`. **Final configuration relative to initial state:** `memoryLeak=false`; `release="new-safe"`; `restartEveryMin=5`

**Verification (V):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 1) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `infrastructure.scheduled_restarts` (severity 1) — Periodic restart causes capacity dips and connection churn.

**Recurrence (R):** `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `payment.non_idempotent_retries` (severity 2) — Provider timeouts or retries can produce ambiguous authorizations without order-keyed idempotency.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `infrastructure.scheduled_restarts` (severity 2) — Periodic restart causes capacity dips and connection churn.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

### `n-DDD` — Outage
**Canonical record:** `n-DDD`. **Final configuration relative to initial state:** `memoryMiB=2048`; `restartEveryMin=5`; `paymentIdempotency=true`

**Verification (V):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `database.missing_index_hidden_by_payment_lock` (severity 1) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `infrastructure.scheduled_restarts` (severity 1) — Periodic restart causes capacity dips and connection churn.

**Recurrence (R):** `application.memory_leak` (severity 3) — Leak runs for ~347.0s to modeled OOM at 75 rps; process restarts do not fix root defect.; `payment.unbounded_lock_convoy` (severity 3) — Primary provider takes 4–6 s under high load while transaction holds inventory locks and a DB connection.; `database.missing_index_hidden_by_payment_lock` (severity 2) — Underlying query remains expensive, although the payment lock convoy dominates total wait.; `infrastructure.scheduled_restarts` (severity 2) — Periodic restart causes capacity dips and connection churn.; `cost.large_memory` (severity 1) — Larger per-replica memory limit increases resource footprint.; `traffic.retry_storm_risk` (severity 1) — Clients are still configured for immediate retry without jitter.

**Modeled OOM time:** 347.0 s (reference estimate).

## 15. Diagnosis catalogue and intermediary action IDs

All diagnosis identifiers are stable. A label is presentation only; the engine checks the ID against the current authored node and actual active fault model.

| ID | Category | Label | Kind |
|---|---|---|---|
| `application.memory_leak` | Application / Code | Retained request objects / memory leak | cause |
| `application.legacy_n_plus_one` | Application / Code | Legacy N+1 query execution | cause |
| `application.payment_in_transaction` | Application / Code | External call inside DB transaction | cause |
| `application.sql_timeout` | Application / Code | Overly permissive query timeout | cause |
| `database.missing_index` | Database | Missing composite index | cause |
| `database.connection_ceiling` | Database | Excessive DB connections / connection ceiling | cause |
| `database.query_saturation` | Database | Query execution / CPU saturation | symptom |
| `database.long_held_locks` | Database | Long-held row locks | symptom |
| `database.pool_wait` | Database | Unbounded DB pool wait | symptom |
| `cache.ttl_stampede` | Cache | Synchronized TTL expiry / cache stampede | cause |
| `cache.stale_availability` | Cache | Stale inventory or availability | symptom |
| `cache.low_hit_ratio` | Cache | Low hit ratio | symptom |
| `cache.redis_outage` | Cache | Redis outage | distractor |
| `traffic.retry_storm` | Traffic / Resilience | Aggressive retries / retry storm | cause |
| `traffic.rate_limit_below_capacity` | Traffic / Resilience | Rate limit below real capacity | cause |
| `traffic.spike` | Traffic / Resilience | Traffic spikes / load shedding | trigger |
| `infrastructure.replica_churn` | Infrastructure | Replica churn / restart loop | symptom |
| `payment.provider_degradation` | External Dependencies / Payments | Provider latency or HTTP 5xx | trigger |
| `payment.missing_guard` | External Dependencies / Payments | Missing circuit breaker / timeout | cause |
| `payment.nonidempotent_retry` | External Dependencies / Payments | Non-idempotent payment retries | cause |
| `payment.reconciliation_backlog` | External Dependencies / Payments | Payment reconciliation backlog | symptom |
| `application.worker_exhaustion` | Application / Code | Worker or request concurrency exhaustion | distractor |
| `application.inefficient_cpu` | Application / Code | Inefficient application CPU work | distractor |
| `application.non_atomic_inventory` | Application / Code | Non-atomic inventory handling | distractor |
| `database.insufficient_capacity` | Database | Insufficient DB capacity | distractor |
| `payment.failover_policy` | External Dependencies / Payments | Provider failover policy | distractor |
| `infrastructure.insufficient_replicas` | Infrastructure | Insufficient replica capacity | distractor |
| `infrastructure.memory_limit_too_small` | Infrastructure | Memory limit too small for current workload | distractor |
| `infrastructure.unbalanced_replicas` | Infrastructure | Unbalanced workload across replicas | distractor |
| `traffic.unbounded_request_queue` | Traffic / Resilience | Unbounded request queue | symptom |

### Exact intermediary identifiers and feedback

#### `f2-AB` — Five-minute availability cache expires in a burst
**After:** `n-AB`. **Re-diagnosis rule:** `True`. **Primary:** `cache.ttl_stampede`. **Present secondary:** `database.missing_index`, `cache.low_hit_ratio`, `cache.stale_availability`.

| Action ID | Choice | Next state | Effect |
|---|---|---|---|
| `continue` | Keep the naïve cache and accept its recurring risks | `n-AB` | Keep the five-minute cache, synchronized miss bursts, potential stale stock indications, and the still-missing reservations index. Continue to Incident 3 with n-AB; the cache masks but does not resolve the original query bottleneck. |
| `replace-cache-with-index` | Retire the naïve cache and create the missing composite index | `n-AA` | Two explicit operations in one checked recovery playbook: (1) create the reservations(sku,status) composite index concurrently; (2) retire the stale synchronized-TTL availability cache. Cache stampede and stale availability disappear AND the underlying unindexed query is repaired. Effective state converges to n-AA. |

**Feedback examples:**

- **CORRECT** `cache.ttl_stampede` — Correct. Popular keys expire together, causing a synchronized burst of misses and database queries. The missing index is a separate unresolved defect.
- **CLOSE** `cache.low_hit_ratio` — You identified the cache misses, but why do they rise simultaneously? Compare timestamps around the five-minute expiration boundary.
- **CLOSE** `cache.stale_availability` — The stale stock display is real. Look at the expiry behavior causing concentrated database traffic; incorrect inventory display is a correctness consequence.
- **CLOSE** `database.missing_index` — True unresolved secondary: the missing reservations index makes the cache-miss burst expensive. The *new* trigger for this intermediary is synchronized TTL expiry; both faults must be addressed for full recovery.
- **WRONG** `cache.redis_outage` — Redis is responding and the cache is operational. The spike correlates with synchronous TTL expiry, not Redis unavailability.

**Hint:** Overlay cache misses, cache hit ratio, SQL availability count, and checkout p95. Do the spikes recur approximately every five minutes?

**Verification:** Verification must separately assess (1) disappearance of periodic cache-miss bursts, (2) uncached availability-query latency, and (3) authoritative inventory/order correctness. Never claim the index was repaired by cache removal. Verification MUST check both the intermediary cause and pre-existing query bottleneck; no successful recovery is claimed merely by changing one setting.

#### `f2-AC` — Oversized DB pools exceed the PostgreSQL connection ceiling
**After:** `n-AC`. **Re-diagnosis rule:** `True`. **Primary:** `database.connection_ceiling`. **Present secondary:** `database.pool_wait`, `database.missing_index`, `database.query_saturation`.

| Action ID | Choice | Next state | Effect |
|---|---|---|---|
| `continue` | Continue with unresolved database connection failures | `n-AC` | Proceed to Incident 3 with n-AC. The observed connection refusals and pool waits remain unresolved; this is an intentional poor outcome, not merely an infrastructure-cost compromise. |
| `rightsize-pool-and-index` | Right-size DB pools and create the missing composite index | `n-AA` | Two explicit operations in one checked recovery playbook: (1) reduce pools from 45 to 20 per replica (40 possible total, under DB max 60); (2) add the reservations(sku,status) composite index concurrently, removing the query-driven demand spike. Both the connection ceiling and the original query bottleneck recover; effective state converges to n-AA. |

**Feedback examples:**

- **CORRECT** `database.connection_ceiling` — Correct. The application now requests enough concurrent connections to exceed PostgreSQL’s configured connection limit under this verified workload.
- **CLOSE** `database.pool_wait` — Pool acquisition waits are real, but check why connection acquisition fails: PostgreSQL server sessions are at the configured limit.
- **WRONG** `cache.redis_outage` — The cache is disabled in this configuration. PostgreSQL connection errors, not Redis, explain the failure.

**Hint:** Compare active server connections with max_connections = 60 and inspect the “too many clients already” logs. The pools can demand 2 × 45 connections.

**Verification:** 4×20 or 2×45 is configured connection capacity, not proof of live exhaustion. Only activate this scenario when the 5× workload actually drives server connections to its limit and connection rejections/pool waits are observable. Verification MUST check both the intermediary cause and pre-existing query bottleneck; no successful recovery is claimed merely by changing one setting.

#### `f2-CB` — Memory is fixed, but checkout remains slow under Black Friday load
**After:** `n-CB`. **Re-diagnosis rule:** `only-if-not-previously-diagnosed`. **Primary:** `database.missing_index`. **Present secondary:** `database.pool_wait`, `database.query_saturation`.

| Action ID | Choice | Next state | Effect |
|---|---|---|---|
| `continue` | Accept the slower checkout and proceed | `n-CB` | The learner knowingly proceeds with an unindexed availability query and slower checkouts. This is an unresolved performance fault; the state remains n-CB. |
| `add-index` | Create the missing composite index concurrently | `n-AA` | Create the composite index on reservations(sku,status) concurrently and verify that availability scans become efficient. The new-safe release and all other settings are unchanged; state matches n-AA. |

**Feedback examples:**

- **CORRECT** `database.missing_index` — Correct. The new release’s reservations(sku,status) availability query lacks the composite index. The memory leak patch did not create it.
- **CLOSE** `database.pool_wait` — Pool wait is a consequence of the slow availability queries. Inspect why those SQL spans take so long.
- **WRONG** `application.memory_leak` — The heap is stable after the leak patch, so the old leak does not explain the remaining slow availability query.

**Hint:** Compare pre/post-patch heap and database latency. Then inspect the reservations(sku,status) availability query plan for a missing composite index.

**Verification:** Check after rollout that the memory leak is no longer active, but that SQL availability scans/pool waits remain until the index is built. A long SQL span is a symptom; the absent composite index is the root cause. Do not repeat this quiz if missing_index was already diagnosed in n-D.

#### `f2-DC` — The index is fixed, but the original memory leak is still active
**After:** `n-DC`. **Re-diagnosis rule:** `False`. **Primary:** `application.memory_leak`. **Present secondary:** `infrastructure.replica_churn`.

| Action ID | Choice | Next state | Effect |
|---|---|---|---|
| `continue` | Keep the index fix and proceed with the leak | `n-DC` | Keep the index repair but leave the already-diagnosed memory leak active. Under the seeded 75-rps peak, a 2×2-GiB fleet reaches its modeled memory limit in roughly 347 seconds, within the seven-minute verification window. Continuing preserves n-DC and may produce repeated restarts; it is not a safe long-term recovery. |
| `patch-leak` | Deploy the memory-leak patch | `n-AA` | Deploy the known leak patch, restoring the default rollout manifest (2 replicas, 512 MiB each). Preserve the previously built reservations index, as required by rollout rules. This yields the same effective state as n-AA. |

**Feedback examples:**

- **CORRECT** `application.memory_leak` — Already diagnosed in Incident 1. The index fixed SQL performance, but it could not remove objects retained by the API. No repeat quiz is required.
- **CLOSE** `infrastructure.replica_churn` — Restarts may be the visible consequence of memory growth. The underlying retained request objects are still present.
- **WRONG** `database.missing_index` — The composite index has already been created; Grafana now shows short availability spans. The persistent failure is in application memory.

**Hint:** Compare indexed availability spans with heap/GC growth. The database got faster, but retained heap continues to grow.

**Verification:** This is a confirmation/failed-verification step, NOT a new root-cause quiz. The learner already correctly diagnosed the memory leak in Incident 1; show rising heap after the index repair and offer repair or continue.

## 16. Implementation guardrails and source caveats

- Use the authored action target and structured state as the contract; test state changes, aliases, and follow-up routing rather than relying on descriptive text. Resolve aliases before selecting intermediary or main scenario. A follow-up must not recursively trigger another follow-up when it converges to `n-AA`.
- The same simulated request events must drive SomeShop behavior and emitted telemetry. Keep session history and scenario phase separate from the persistent configuration. No need to simulate 84 separate infrastructure deployments.
- Diagnosis options are not themselves new decision-graph nodes; wrong/close attempts are session events. Display the final outcome tier separately from the actual actions, cost, user impact, and diagnostic attempts.
- **Existing source caveat (payment):** the shared primary provider is degraded, but the JSON explicitly sets `secondaryHealthyInVerification=true` and `secondaryDegradesInRecurrence=true`. Interpret the statement that the external disturbance persists on every route as applying to the shared primary-provider fault and recurrence scenario; a failover can temporarily improve customer impact during verification. The active provider must drive the shop and telemetry. The authored `providerBaseline`/`customerImpact` descriptions are not a calibrated per-route customer-facing score. No tier or route has been changed in this document to resolve that wording discrepancy.
- **Existing source caveat (time):** the reference leak model starts at baseline heap at a new scenario window, while configuration persists. Retained heap within a window still evolves with admitted requests; these times are modeled assumptions, not measured OOM events.
- **Implementation status:** the agreed design is the baseline. The running simulator, real telemetry integration, final calibration and learner testing are not established by this document. Check the actual repository before making claims about which features have been implemented.

### Suggested Claude Code instruction

Add this to `CLAUDE.md` (do not overwrite existing project instructions):

> Read `ARCHITECTURE.md` before implementing or changing incident flow, simulation, diagnosis, telemetry or scoring. Use its referenced JSON as the authoritative scenario data. Consult the relevant sections/node IDs, preserve agreed paths and persistent consequences, and do not introduce new incidents or intermediary branches without explicit approval. If implementation reveals a contradiction, explain it and propose the smallest correction; update the JSON, tests and affected documentation together. Treat reference parameters and scores as provisional until calibrated.

