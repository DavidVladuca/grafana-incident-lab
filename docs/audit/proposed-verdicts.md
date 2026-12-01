# Proposed verdicts for the repairs not agreed yet

Made by `node server/scripts/propose-verdicts.mjs`: each repair's 15-minute aftermath, written offline and read as closing reads it (the mean of minutes 2 to 15 after the repair, rules of `server/game/health.ts`). **Proposals only**: a verdict counts once agreed and entered in `server/game/expected.ts`. The same measurement is held to the 12 agreed repairs.

- **S** Stable, **P** Partly stable, **F** Still failing.
- **Game** is the seed a game uses for that incident's closing history, then the seeds 42, 7, 42-2.
- **Proposed** is the verdict most seeds give; the game's own counts when they tie.
- **Check** marks the 1 proposal worth a look: the seeds differ, or a reading lies near a limit.
- The numbers are the game's seed.

## Incident 2

| Node | Action | Proposed | Game / 42 / 7 / 42-2 | Reading | Check |
|---|---|---|---|---|---|
| `n-B` | A Deploy batched-availability hotfix to the legacy release | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-B` | B Cache availability for 5 minutes | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-B` | C Scale PostgreSQL up one tier | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.4 s, 0 restarts |  |
| `n-B` | D Increase SQL statement timeout 2 s → 15 s | F | F F F F | 9.9% failing, 0.0% rejected, checkout p95 2.3 s, 0 restarts |  |
| `n-C` | A Add PgBouncer in front of PostgreSQL | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 12 restarts |  |
| `n-C` | B Deploy the leak patch | F | F F F F | 5.9% failing, 0.0% rejected, checkout p95 2.1 s, 0 restarts |  |
| `n-C` | C Raise PostgreSQL max_connections 60 → 150 | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 12 restarts |  |
| `n-C` | D Rate-limit checkout to 50 req/s | F | F F F F | 99% failing, 1.1% rejected, checkout p95 0.3 s, 12 restarts |  |
| `n-D` | A Deploy the leak patch | F | F F F F | 5.3% failing, 0.0% rejected, checkout p95 2.2 s, 0 restarts |  |
| `n-D` | B Scale to four 2-GiB API replicas | P | P P P P | 7.0% failing, 0.0% rejected, checkout p95 0.5 s, 4 restarts |  |
| `n-D` | C Create the missing composite index concurrently | F | F F F F | 9.1% failing, 0.0% rejected, checkout p95 3.8 s, 4 restarts |  |
| `n-D` | D Schedule rolling restart every 5 minutes | F | F F F F | 12% failing, 0.0% rejected, checkout p95 3.7 s, 2 restarts |  |

## Incident 3

| Node | Action | Proposed | Game / 42 / 7 / 42-2 | Reading | Check |
|---|---|---|---|---|---|
| `n-AB` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-AB` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 75% failing, 0.0% rejected, checkout p95 3.2 s, 0 restarts |  |
| `n-AB` | C Fail over to the secondary payment provider | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-AB` | D Create the missing composite index concurrently | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-AC` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-AC` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 70% failing, 0.0% rejected, checkout p95 3.5 s, 0 restarts |  |
| `n-AC` | C Fail over to the secondary payment provider | S | S S S S | 1.3% failing, 0.0% rejected, checkout p95 0.4 s, 0 restarts |  |
| `n-AC` | D Cap DB pool per replica 45 → 24 | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-AD` | A Enable prevalidated transaction-safe checkout flow (feature flag) | P | P P P P | 0.0% failing, 69% rejected, checkout p95 4.7 s, 0 restarts |  |
| `n-AD` | B Add a 2 s payment timeout + circuit breaker | P | P P P P | 16% failing, 74% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-AD` | C Fail over to the secondary payment provider | P | P P P P | 0.0% failing, 69% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-AD` | D Enable client exponential backoff with jitter | F | F F F F | 29% failing, 62% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-BA` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-BA` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 76% failing, 0.0% rejected, checkout p95 3.2 s, 0 restarts |  |
| `n-BA` | C Fail over to the secondary payment provider | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-BA` | D Add payment idempotency keys and stop retrying on ambiguous timeouts | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-BB` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-BB` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 75% failing, 0.0% rejected, checkout p95 3.2 s, 0 restarts |  |
| `n-BB` | C Fail over to the secondary payment provider | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.3 s, 0 restarts |  |
| `n-BB` | D Deploy the batched-availability hotfix to the legacy release | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-BC` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-BC` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 81% failing, 0.0% rejected, checkout p95 3.0 s, 0 restarts |  |
| `n-BC` | C Fail over to the secondary payment provider | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 0.4 s, 0 restarts |  |
| `n-BC` | D Add 2 more API replicas (2 → 4) | F | F F F F | 75% failing, 0.0% rejected, checkout p95 6.3 s, 0 restarts |  |
| `n-BD` | A Enable prevalidated transaction-safe checkout flow (feature flag) | F | F F F F | 88% failing, 0.0% rejected, checkout p95 10.7 s, 0 restarts |  |
| `n-BD` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 81% failing, 0.0% rejected, checkout p95 2.9 s, 0 restarts |  |
| `n-BD` | C Restore SQL statement timeout 15 s → 2 s | F | F F F F | 87% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-BD` | D Add payment idempotency keys and stop retrying on ambiguous timeouts | F | F F F F | 88% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-CA` | A Enable prevalidated transaction-safe checkout flow (feature flag) | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CA` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CA` | C Deploy the leak patch | F | F F F F | 95% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-CA` | D Fail over to the secondary payment provider | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CB` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-CB` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 82% failing, 0.0% rejected, checkout p95 2.9 s, 0 restarts |  |
| `n-CB` | C Create the missing composite index concurrently | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-CB` | D Fail over to the secondary payment provider | F | F F F F | 6.4% failing, 0.0% rejected, checkout p95 2.3 s, 0 restarts |  |
| `n-CC` | A Enable prevalidated transaction-safe checkout flow (feature flag) | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CC` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CC` | C Deploy the leak patch | F | F F F F | 88% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-CC` | D Add payment idempotency keys and stop retrying on ambiguous timeouts | F | F F F F | 100% failing, 0.0% rejected, checkout p95 0.0 s, 8 restarts |  |
| `n-CD` | A Enable prevalidated transaction-safe checkout flow (feature flag) | F | F F F F | 99% failing, 1.4% rejected, checkout p95 0.2 s, 6 restarts |  |
| `n-CD` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 93% failing, 8.7% rejected, checkout p95 0.7 s, 6 restarts |  |
| `n-CD` | C Deploy the leak patch | F | F F F F | 32% failing, 75% rejected, checkout p95 2.6 s, 0 restarts |  |
| `n-CD` | D Enable client exponential backoff with jitter | F | F F F F | 89% failing, 10% rejected, checkout p95 0.9 s, 6 restarts |  |
| `n-DA` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-DA` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 82% failing, 0.0% rejected, checkout p95 2.9 s, 0 restarts |  |
| `n-DA` | C Create the missing composite index concurrently | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-DA` | D Fail over to the secondary payment provider | F | F F F F | 6.4% failing, 0.0% rejected, checkout p95 2.3 s, 0 restarts |  |
| `n-DB` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 2.0% failing, 0.0% rejected, checkout p95 5.8 s, 4 restarts |  |
| `n-DB` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 72% failing, 0.0% rejected, checkout p95 3.7 s, 4 restarts |  |
| `n-DB` | C Deploy the leak patch | F | F F F F | 88% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-DB` | D Cap DB pool per replica 20 → 12 | F | F F F F | 86% failing, 0.0% rejected, checkout p95 3.8 s, 4 restarts |  |
| `n-DC` | A Enable prevalidated transaction-safe checkout flow (feature flag) | F | F F P F | 52% failing, 0.0% rejected, checkout p95 8.5 s, 8 restarts | seeds differ, near a limit |
| `n-DC` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 81% failing, 0.0% rejected, checkout p95 6.9 s, 6 restarts |  |
| `n-DC` | C Deploy the leak patch | F | F F F F | 86% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-DC` | D Fail over to the secondary payment provider | F | F F F F | 12% failing, 0.0% rejected, checkout p95 1.7 s, 4 restarts |  |
| `n-DD` | A Enable prevalidated transaction-safe checkout flow (feature flag) | S | S S S S | 0.0% failing, 0.0% rejected, checkout p95 5.6 s, 0 restarts |  |
| `n-DD` | B Add a 2 s payment timeout + circuit breaker | F | F F F F | 83% failing, 0.0% rejected, checkout p95 6.9 s, 7 restarts |  |
| `n-DD` | C Deploy the leak patch | F | F F F F | 88% failing, 0.0% rejected, checkout p95 2.5 s, 0 restarts |  |
| `n-DD` | D Add payment idempotency keys and stop retrying on ambiguous timeouts | F | F F F F | 89% failing, 0.0% rejected, checkout p95 6.1 s, 7 restarts |  |

