import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, validateState, type SystemState } from '../../../src/sim/contract.ts';
import { ACTION_IDS, ACTIONS, TITLE_TO_ACTION, actionForTitle, applyAction, diffStates, normalizeState, type ActionId } from '../../../src/sim/actions.ts';
import { tree } from './tree.ts';

const s = (o: Partial<SystemState> = {}): SystemState => ({ ...INITIAL_STATE, ...o });

describe('title → ActionId table', () => {
  const titles = new Set(Object.values(tree.nodes).flatMap((n) => n.choices.map((c) => c.title)));

  it('maps every choice title in the tree', () => {
    for (const t of titles) expect(() => actionForTitle(t), t).not.toThrow();
  });

  it('has no entry that the tree does not use, and every ActionId is reachable', () => {
    for (const t of Object.keys(TITLE_TO_ACTION)) expect(titles.has(t), `unused title: ${t}`).toBe(true);
    const used = new Set(Object.values(TITLE_TO_ACTION));
    for (const id of ACTION_IDS) expect(used.has(id), `no title maps to ${id}`).toBe(true);
    expect(Object.keys(ACTIONS).sort()).toEqual([...ACTION_IDS].sort());
  });

  it('lists the merged titles (the table printed in the plan)', () => {
    const byAction = new Map<ActionId, string[]>();
    for (const [t, id] of Object.entries(TITLE_TO_ACTION)) byAction.set(id, [...(byAction.get(id) ?? []), t]);
    const merged = [...byAction].filter(([, ts]) => ts.length > 1);
    expect(merged.map(([id, ts]) => [id, ts.length])).toEqual([
      ['patch-leak', 2],
      ['scale-replicas-4', 3],
      ['add-cache', 2],
      ['batched-hotfix', 2],
    ]);
  });
});

describe('applyAction rules', () => {
  it('is pure', () => {
    const before = s();
    const frozen = JSON.stringify(before);
    applyAction(before, 'patch-leak');
    expect(JSON.stringify(before)).toBe(frozen);
  });

  it('every action yields a valid state from every design state', () => {
    for (const st of Object.values(tree.designMeta.states)) for (const id of ACTION_IDS) expect(validateState(applyAction(st, id)).ok, id).toBe(true);
  });

  it('release rollouts re-apply the default manifest (2 replicas, 512 MiB) and keep config, DB settings and cron', () => {
    const busy = s({ replicas: 4, memoryMiB: 2048, poolPerReplica: 45, postgresMaxConnections: 150, dbSize: 'large', pgBouncer: true, restartEveryMin: 5, admissionRps: 50, sqlTimeoutSec: 15, indexPresent: true });
    for (const id of ['patch-leak', 'rollback', 'restructure-checkout'] as const) {
      const out = applyAction(busy, id);
      expect(out.replicas, id).toBe(2);
      expect(out.memoryMiB, id).toBe(512);
      expect({ p: out.poolPerReplica, m: out.postgresMaxConnections, d: out.dbSize, b: out.pgBouncer, r: out.restartEveryMin, a: out.admissionRps, q: out.sqlTimeoutSec, i: out.indexPresent }, id).toEqual({ p: 45, m: 150, d: 'large', b: true, r: 5, a: 50, q: 15, i: true });
    }
    const legacy = applyAction(busy, 'rollback');
    expect(applyAction({ ...legacy }, 'batched-hotfix')).toMatchObject({ release: 'legacy-patched', replicas: 2, memoryMiB: 512 });
  });

  it('non-rollout actions leave the manifest alone', () => {
    const out = applyAction(s({ replicas: 4, memoryMiB: 2048 }), 'create-index');
    expect([out.replicas, out.memoryMiB]).toEqual([4, 2048]);
    expect(applyAction(s({ memoryMiB: 2048 }), 'scale-replicas-4')).toMatchObject({ replicas: 4, memoryMiB: 2048 });
  });

  it('patch-leak and rollback turn the leak off; patch gives new-safe, rollback legacy', () => {
    expect(applyAction(s(), 'patch-leak')).toMatchObject({ release: 'new-safe', memoryLeak: false });
    expect(applyAction(s(), 'rollback')).toMatchObject({ release: 'legacy', memoryLeak: false });
  });

  it('a DB tier-up raises max_connections 60 → 150 and sets the tier', () => {
    expect(applyAction(s(), 'db-tier-up')).toMatchObject({ postgresMaxConnections: 150, dbSize: 'large' });
  });

  it('a rollback does not build the reservations index', () => {
    expect(applyAction(s({ indexPresent: false }), 'rollback').indexPresent).toBe(false);
  });

  it('restructuring checkout moves payment out of the transaction and adds an idempotency key', () => {
    expect(applyAction(s(), 'restructure-checkout')).toMatchObject({ paymentFlow: 'short-transaction', paymentIdempotency: true });
  });

  it('applying the same idempotent action twice changes nothing more', () => {
    for (const id of ACTION_IDS) {
      if (id === 'patch-leak' || id === 'rollback' || id === 'restructure-checkout' || id === 'batched-hotfix') continue;
      expect(applyAction(applyAction(s(), id), id), id).toEqual(applyAction(s(), id));
    }
  });
});

describe('normalizeState (the design merge rule)', () => {
  it('ignores the reservations index under a legacy release only', () => {
    expect(diffStates(s({ release: 'legacy', memoryLeak: false, indexPresent: true }), s({ release: 'legacy', memoryLeak: false }))).toEqual([]);
    expect(diffStates(s({ indexPresent: true }), s())).toHaveLength(1);
    expect(normalizeState(s({ release: 'legacy-patched', memoryLeak: false, indexPresent: true })).indexPresent).toBe(false);
  });
});
