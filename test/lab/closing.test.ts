// When an incident can be closed: the change is in effect, the signals have settled, or the longest wait is over.

import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { assessClosing, MAX_WAIT_SEC, readingsOf, readWritten, SETTLE_SEC, WRITTEN_READ_EVERY_MS, WRITTEN_READS, WRITTEN_SETTLE_MS } from '../../server/game/closing.ts';
import { watchOf } from '../../server/game/content.ts';
import { changedSettings, effectChecks, inEffect, type Change, type Sources } from '../../server/game/effects.ts';
import { healthQueries, NO_HEALTH, type Health } from '../../server/game/health.ts';
import { ACTIONS, readDesign, repair, situationOf } from '../../server/game/path.ts';

const design = readDesign(fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url)));
const { states } = design.designMeta;
const APPLIED = 1_000_000_000;

const change = (from: string, to: string): Change => ({ runId: 'r-test', prev: states[from], next: states[to], appliedAtMs: APPLIED });

/** Every action of the design as a change. */
const ALL_ACTIONS = Object.entries(design.nodes).flatMap(([from, node]) =>
  (node.choices ?? []).map(({ target }, i) => [`${from} ${ACTIONS[i]}`, from, target] as const),
);

describe('effect checks', () => {
  it.each(ALL_ACTIONS)('%s has a check that it took effect, and something to watch', (_, from, to) => {
    const repaired = change(from, to);
    expect(changedSettings(repaired.prev, repaired.next).length).toBeGreaterThan(0);
    const checks = effectChecks(repaired, APPLIED + 60_000);
    expect(checks.length).toBeGreaterThan(0);
    for (const c of checks) expect(c.query).toContain('lab_run_id="r-test"');
    // The overview line comes on top of at least one line about the change.
    expect(watchOf(from, repaired.prev, repaired.next).checks.length).toBeGreaterThanOrEqual(2);
  });

  const only = (from: string, to: string, atMs = APPLIED + 60_000) => effectChecks(change(from, to), atMs);

  it('asks for the new version alone to serve after a release', () => {
    const [check, ...rest] = only('n-root', 'n-A');
    expect(rest).toEqual([]);
    expect(check.query).toContain('service_version="2026.11.3"');
    expect([check.holds(1), check.holds(0.998), check.holds(null)]).toEqual([true, false, false]);
  });

  it('asks every pod to report a new configuration since the repair, once for several settings', () => {
    const [check, ...rest] = only('n-AA', 'n-AAA');
    expect(rest).toEqual([]);
    expect(check.from).toBe('events');
    expect(check.query).toContain('k8s_event_reason="ConfigApplied"');
    // The window reaches back to a little before the repair.
    expect(check.query).toContain('[70s]');
    expect([check.holds(states['n-AA'].replicas), check.holds(1), check.holds(null)]).toEqual([true, false, false]);
  });

  it('asks for the finished index and the new payment provider', () => {
    const [index] = only('n-A', 'n-AA');
    expect(index.query).toContain('postgresql_index_build_progress_ratio');
    expect([index.holds(1), index.holds(0.9), index.holds(null)]).toEqual([true, false, false]);
    const [provider] = only('n-AA', 'n-AAC');
    expect(provider.query).toContain('server_address="payments-secondary.example"');
  });

  it('is not in effect before the repair, or while any check fails', async () => {
    const sources = (value: number): Sources => ({ metrics: { query: async () => value }, events: { query: async () => value } });
    const repaired = change('n-root', 'n-A');
    expect(await inEffect(sources(1), repaired, APPLIED)).toBe(false);
    expect(await inEffect(sources(1), repaired, APPLIED + 1000)).toBe(true);
    expect(await inEffect(sources(0), repaired, APPLIED + 1000)).toBe(false);
  });
});

describe('closing', () => {
  const GOOD: Health = {
    checkoutsPerSec: 100,
    failedCheckouts: 0,
    providerFailures: 0,
    rejectedCheckouts: 0,
    serverErrors: 0,
    checkoutSec: 0.3,
    providerSec: 0.28,
    waiting: 0,
    restarts: 0,
    podsAvailable: 2,
  };

  /** A world that changes over time, in seconds since the repair. */
  interface World {
    inEffectFrom?: number;
    failing?: (sec: number) => number | null;
    restartsAt?: number[];
  }

  function sources({ inEffectFrom = 20, failing = () => 0, restartsAt = [] }: World): Sources {
    const names = healthQueries('r-test');
    return {
      metrics: {
        async query(expr, atMs) {
          const sec = (atMs! - APPLIED) / 1000;
          const name = (Object.keys(names) as (keyof Health)[]).find((n) => names[n] === expr);
          // The restart check looks back over the settle time.
          if (expr.includes('k8s_container_restarts') && expr.includes(`[${SETTLE_SEC}s]`)) return restartsAt.some((r) => r <= sec && r > sec - SETTLE_SEC) ? 1 : 0;
          // The window of a verdict counts all of its restarts.
          if (expr.includes('k8s_container_restarts') && expr.includes('[900s]')) return restartsAt.length;
          if (name === 'failedCheckouts') return failing(sec);
          if (name) return GOOD[name];
          return sec >= inEffectFrom ? 1 : 0;
        },
      },
      events: { query: async () => 0 },
    };
  }

  const at = (world: World, sec: number) => assessClosing(sources(world), change('n-root', 'n-A'), APPLIED + sec * 1000);

  it('says the change is still taking effect until it has', async () => {
    expect(await at({ inEffectFrom: 90 }, 60)).toMatchObject({ settled: false, canClose: false, waiting: 'taking-effect' });
    expect(await at({ inEffectFrom: 90 }, 95)).toMatchObject({ settled: false, canClose: false, waiting: 'changing' });
  });

  it('settles once the change has been in effect for the settle time', async () => {
    expect(await at({ inEffectFrom: 90 }, 90 + SETTLE_SEC - 1)).toMatchObject({ settled: false, waiting: 'changing' });
    expect(await at({ inEffectFrom: 90 }, 90 + SETTLE_SEC)).toMatchObject({ settled: true, canClose: true, waiting: null, verdict: 'stable' });
  });

  it('waits for the verdict to have held for the settle time', async () => {
    const world: World = { failing: (sec) => (sec < 100 ? 0.5 : 0) };
    expect(await at(world, 100 + SETTLE_SEC - 10)).toMatchObject({ settled: false, waiting: 'changing', verdict: 'stable' });
    expect(await at(world, 100 + SETTLE_SEC + 30)).toMatchObject({ settled: true, verdict: 'stable' });
  });

  it('settles on a shop that goes on failing', async () => {
    expect(await at({ failing: () => 0.8 }, 180)).toMatchObject({ settled: true, verdict: 'still-failing' });
  });

  it('starts the count again after a container restart', async () => {
    const world: World = { restartsAt: [150] };
    expect(await at(world, 150 + SETTLE_SEC - 10)).toMatchObject({ settled: false, waiting: 'changing' });
    expect(await at(world, 150 + SETTLE_SEC)).toMatchObject({ settled: true });
  });

  it('does not settle without a verdict', async () => {
    expect(await at({ failing: () => null }, 200)).toMatchObject({ settled: false, waiting: 'changing', verdict: null });
  });

  it('can close after the longest wait, whatever the signals do', async () => {
    const never: World = { inEffectFrom: Infinity, failing: () => 0.9 };
    expect(await at(never, MAX_WAIT_SEC - 1)).toMatchObject({ canClose: false });
    expect(await at(never, MAX_WAIT_SEC)).toMatchObject({ canClose: true, settled: false, verdict: 'still-failing' });
    const restarting: World = { restartsAt: [200, 300, 400] };
    expect(await at(restarting, MAX_WAIT_SEC)).toMatchObject({ canClose: true, settled: false });
  });

  it('can close after the longest wait even when the events cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const silent: Sources = { ...sources({}), events: { query: async () => Promise.reject(new Error('no answer')) } };
    // A repair whose effect only the events show.
    const assess = (sec: number) => assessClosing(silent, change('n-AA', 'n-AAA'), APPLIED + sec * 1000);
    await expect(assess(MAX_WAIT_SEC - 1)).rejects.toThrow('no answer');
    expect(await assess(MAX_WAIT_SEC)).toMatchObject({ canClose: true, settled: false, verdict: 'stable' });
    vi.restoreAllMocks();
  });

  describe('the 15 minutes of a written history', () => {
    const read = async (metrics: Sources['metrics']) => {
      const waits: number[] = [];
      const health = await readWritten(metrics, 'r-test', APPLIED, async (ms) => void waits.push(ms));
      return { health, waits };
    };

    it('are the mean of minutes 2 to 15 after the repair, with the restarts of all of them', async () => {
      // Everything fails during the rollout, a fifth of the checkouts for the next seven minutes, none after that.
      const { health, waits } = await read(sources({ failing: (sec) => (sec <= 60 ? 1 : sec <= 8 * 60 ? 0.2 : 0), restartsAt: [300, 600, 700] }).metrics);
      expect(health.failedCheckouts).toBeCloseTo(0.1);
      expect(health.checkoutSec).toBeCloseTo(0.3);
      expect(health).toMatchObject({ checkoutsPerSec: 100, restarts: 3 });
      expect(waits).toEqual([WRITTEN_SETTLE_MS]);
    });

    it('are read again until the last minute has arrived', async () => {
      let asked = 0;
      const world = sources({}).metrics;
      const late: Sources['metrics'] = {
        query: async (expr, atMs) => (expr === healthQueries('r-test').checkoutsPerSec && atMs === APPLIED + 15 * 60_000 && ++asked < 3 ? null : world.query(expr, atMs)),
      };
      expect((await read(late)).waits).toEqual([WRITTEN_SETTLE_MS, WRITTEN_READ_EVERY_MS, WRITTEN_READ_EVERY_MS]);
    });

    it('come back empty when the metrics never answer', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { health, waits } = await read({ query: async () => Promise.reject(new Error('no answer')) });
      expect(health).toEqual(NO_HEALTH);
      expect(waits).toHaveLength(WRITTEN_READS);
      vi.restoreAllMocks();
    });
  });

  it('shows the numbers behind the verdict', () => {
    expect(readingsOf(GOOD).map((r) => r.value)).toEqual(['0.0%', '0.3 s', '0.0%', '0']);
    expect(readingsOf({ ...GOOD, failedCheckouts: 0.0002, serverErrors: 0.4, checkoutSec: 5.6, providerSec: 5.58, rejectedCheckouts: 0.694 }).map((r) => r.value)).toEqual([
      '40.0%',
      '5.6 s (payment call 5.6 s)',
      '69.4%',
      '0',
    ]);
    expect(readingsOf({ ...GOOD, failedCheckouts: null, checkoutSec: null, rejectedCheckouts: 0.0002, restarts: 4 }).map((r) => r.value)).toEqual(['Not available', 'Not available', 'under 0.1%', '4']);
  });

  it('can close each of the built repairs', () => {
    for (const step of ['n-root', 'n-A', 'n-AA'].map((node) => situationOf(design, node)!)) {
      for (const action of ACTIONS) {
        const { target } = repair(design, step, action);
        expect(effectChecks(change(step.node, target), APPLIED + 60_000).length).toBeGreaterThan(0);
      }
    }
  });
});
