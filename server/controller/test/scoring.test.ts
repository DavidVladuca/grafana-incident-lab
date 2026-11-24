import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, type SystemState } from '../../../src/sim/contract.ts';
import { score, tierOf, type Issue, type IssueId, type Severity } from '../../../src/sim/scoring.ts';
import { HEALTH_TIERS } from '../../../src/sim/tree.ts';
import { tree } from './tree.ts';

const leaves = Object.values(tree.nodes).filter((n) => n.stage === 3);
const states = tree.designMeta.states;

// Leaf issue text → issue id (test-side only: the scoring code never reads text).
const TEXT_TO_ID: [RegExp, IssueId][] = [
  [/payment call still/, 'payment-in-transaction'],
  [/idempotency key/, 'no-idempotency'],
  [/no payment timeout\/circuit breaker/, 'no-payment-guard'],
  [/retry without backoff/, 'retry-storm'],
  [/memory leak still active/, 'memory-leak'],
  [/reservations\(sku, status\) lacks an index/, 'missing-index'],
  [/legacy N\+1/, 'legacy-n-plus-one'],
  [/rolled-back legacy release/, 'legacy-release'],
  [/naive synchronized/, 'cache-stampede'],
  [/rate limit sheds/, 'rate-limit-sheds'],
  [/connection ceiling/, 'connection-ceiling'],
  [/SQL timeout 15 s/, 'permissive-sql-timeout'],
  [/rolling restarts/, 'scheduled-restarts'],
];
const SEV: Record<string, Severity> = { minor: 1, major: 2, critical: 3 };

function parseRun(outcome: string, run: 'V' | 'R'): { id: IssueId; severity: Severity }[] {
  const line = outcome.match(new RegExp(`${run === 'V' ? 'Verification \\(V\\)' : 'Recurrence \\(R\\)'}: (.*)`))?.[1];
  if (line === undefined) throw new Error(`no ${run} line`);
  if (line.trim() === 'no issues') return [];
  return line.split(/(?<=\[(?:minor|major|critical)\]); /).map((part) => {
    const m = part.match(/^(.*) \[(minor|major|critical)\]$/);
    if (!m) throw new Error(`cannot parse "${part}"`);
    const id = TEXT_TO_ID.find(([re]) => re.test(m[1]!))?.[1];
    if (!id) throw new Error(`no issue id for "${m[1]}"`);
    return { id, severity: SEV[m[2]!]! };
  });
}

/**
 * The leaves list only the three worst issues of each run, so the cross-check is: every listed issue is in score()
 * with the same severity; a list of fewer than three is complete; a list of three leaves out nothing worse than its
 * mildest entry.
 */
function compareLists(listed: { id: IssueId; severity: Severity }[], computed: Issue[]): string[] {
  const out: string[] = [];
  for (const l of listed) {
    const c = computed.find((x) => x.id === l.id);
    if (!c) out.push(`listed ${l.id} [${l.severity}] but score() has none`);
    else if (c.severity !== l.severity) out.push(`${l.id}: listed ${l.severity}, score() ${c.severity}`);
  }
  const listedIds = new Set(listed.map((l) => l.id));
  const floor = listed.length >= 3 ? Math.min(...listed.map((l) => l.severity)) : 0;
  for (const c of computed) if (!listedIds.has(c.id) && c.severity > floor) out.push(`score() has ${c.id} [${c.severity}] which the leaf does not list`);
  return out;
}

/** Known design issues (docs/plans/step-3-game-engine.md, "Design issues"): cases the leaf text contradicts the design's own state. */
const KNOWN_LIST_FAILURES: Record<string, string> = {
  'n-DDC': 'final state keeps restartEveryMin=5, but the leaf lists no rolling-restart issue (design issue 1)',
};

describe('score(): health tier of the 64 leaves', () => {
  it('has 64 leaves', () => expect(leaves).toHaveLength(64));

  it('gives every leaf the health the design states', () => {
    const wrong = leaves.filter((l) => score(states[l.id]!).tier !== l.health).map((l) => `${l.id}: design ${l.health}, score() ${score(states[l.id]!).tier}`);
    expect(wrong).toEqual([]);
  });

  it('uses all four tiers, with the expected distribution', () => {
    const count = Object.fromEntries(HEALTH_TIERS.map((t) => [t, leaves.filter((l) => score(states[l.id]!).tier === t).length]));
    expect(Object.values(count).reduce((a, b) => a + b, 0)).toBe(64);
    expect(count['Resilient']).toBe(leaves.filter((l) => l.health === 'Resilient').length);
    expect(count['Resilient']).toBeGreaterThan(0);
  });

  it('matches the issue lists in the leaf text (top three per run), except the known design issue', () => {
    const problems: string[] = [];
    for (const l of leaves) {
      const s = score(states[l.id]!);
      const diffs = [...compareLists(parseRun(l.outcome, 'V'), s.V).map((d) => `V ${d}`), ...compareLists(parseRun(l.outcome, 'R'), s.R).map((d) => `R ${d}`)];
      if (diffs.length && !(l.id in KNOWN_LIST_FAILURES)) problems.push(`${l.id}: ${diffs.join(' | ')}`);
      if (!diffs.length && l.id in KNOWN_LIST_FAILURES) problems.push(`${l.id} is marked as a known failure but now matches`);
    }
    expect(problems).toEqual([]);
  });

  it('known list failure n-DDC is exactly the missing rolling-restart issue', () => {
    const l = tree.nodes['n-DDC']!;
    const s = score(states['n-DDC']!);
    const diffs = [...compareLists(parseRun(l.outcome, 'V'), s.V), ...compareLists(parseRun(l.outcome, 'R'), s.R)];
    expect(diffs.every((d) => d.includes('scheduled-restarts'))).toBe(true);
    expect(diffs.length).toBeGreaterThan(0);
  });
});

describe('score(): tiers and invariants', () => {
  const mk = (o: Partial<SystemState>): SystemState => ({ ...INITIAL_STATE, ...o });

  it('implements the tier rules', () => {
    const i = (severity: Severity): Issue => ({ id: 'no-idempotency', label: '', severity });
    expect(tierOf([i(3)], [], 0)).toBe('Outage');
    expect(tierOf([], [i(3)], 0)).toBe('Degraded');
    expect(tierOf([i(2)], [], 0)).toBe('Degraded');
    expect(tierOf([], [i(2)], 0)).toBe('Stable with debt');
    expect(tierOf([], [], 3)).toBe('Stable with debt');
    expect(tierOf([i(1)], [i(1)], 2)).toBe('Resilient');
    expect(tierOf([], [], 0)).toBe('Resilient');
  });

  it('is pure and reads only the state', () => {
    const st = mk({});
    const frozen = JSON.stringify(st);
    expect(score(st)).toEqual(score({ ...st }));
    expect(JSON.stringify(st)).toBe(frozen);
  });

  it('orders issues worst first and reports V and R separately', () => {
    const s = score(states['n-AAB']!);
    expect(s.V.map((x) => x.severity)).toEqual([...s.V.map((x) => x.severity)].sort((a, b) => b - a));
    expect(s.V.find((x) => x.id === 'no-idempotency')!.severity).toBe(1);
    expect(s.R.find((x) => x.id === 'no-idempotency')!.severity).toBe(2);
  });

  // Every combination of the fields the rules read, plus the release/leak pairs the contract allows.
  const releases: [SystemState['release'], boolean][] = [['new-leaky', true], ['new-leaky', false], ['new-safe', false], ['legacy', false], ['legacy-patched', false]];
  function* sweep(): Generator<SystemState> {
    for (const [release, memoryLeak] of releases)
      for (const memoryMiB of [512, 2048])
        for (const replicas of [2, 4])
          for (const poolPerReplica of [12, 20, 45])
            for (const postgresMaxConnections of [60, 150])
              for (const pgBouncer of [false, true])
                for (const cache of ['none', 'naive-5min'] as const)
                  for (const admissionRps of [null, 50])
                    for (const clientBackoff of [false, true])
                      for (const paymentFlow of ['inside-transaction', 'short-transaction'] as const)
                        for (const paymentGuard of ['none', 'timeout+breaker'] as const)
                          for (const paymentIdempotency of [false, true])
                            for (const paymentProvider of ['primary', 'secondary'] as const)
                              for (const indexPresent of [false, true])
                                for (const restartEveryMin of [null, 5])
                                  for (const sqlTimeoutSec of [2, 15])
                                    yield mk({ release, memoryLeak, memoryMiB, replicas, poolPerReplica, postgresMaxConnections, pgBouncer, cache, admissionRps, clientBackoff, paymentFlow, paymentGuard, paymentIdempotency, paymentProvider, indexPresent, restartEveryMin, sqlTimeoutSec });
  }

  it('invariants hold over every combination of the scored fields', () => {
    const rank: Record<string, number> = { Outage: 0, Degraded: 1, 'Stable with debt': 2, Resilient: 3 };
    let n = 0;
    const broken: string[] = [];
    for (const st of sweep()) {
      n++;
      const t = score(st).tier;
      if (st.memoryLeak && rank[t]! > rank['Degraded']!) broken.push(`leak on but ${t}: ${JSON.stringify(st)}`);
      if (st.paymentFlow === 'inside-transaction' && st.paymentProvider === 'primary' && st.paymentGuard === 'none' && t !== 'Outage') broken.push(`unguarded payment in transaction but ${t}`);
      if (st.paymentFlow === 'inside-transaction' && st.paymentProvider === 'secondary' && st.paymentGuard === 'none' && rank[t]! > rank['Degraded']!) broken.push(`failover alone but ${t}`);
      if (broken.length > 5) break;
    }
    expect(n).toBeGreaterThan(100_000);
    expect(broken).toEqual([]);
  });
});
