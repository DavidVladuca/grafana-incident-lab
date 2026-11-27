import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, type SystemState } from '../../../src/sim/contract.ts';
import { planTransitions } from '../model/topology.ts';
import { logsOf, makeHarness, metric } from './helpers.ts';

const LEGACY: SystemState = { ...INITIAL_STATE, release: 'legacy', memoryLeak: false };
const NEW_SAFE: SystemState = { ...INITIAL_STATE, release: 'new-safe', memoryLeak: false };

/** Minutes between the deploy and the first OOMKilled event, or null. */
async function minutesToFirstOom(memoryMiB: number, maxMinutes: number): Promise<number | null> {
  const h = makeHarness({ state: LEGACY, scenario: 'incident-1' });
  await h.run(1);
  const deployAt = h.now();
  h.engine.applyState({ ...INITIAL_STATE, memoryMiB });
  for (let m = 0; m < maxMinutes * 2; m++) {
    await h.run(0.5);
    const o = logsOf(h.sink, 'k8s-events', 'OOMKilled');
    if (o.length) return (o[0]!.timeMs - deployAt) / 60_000;
  }
  return null;
}

describe('planTransitions', () => {
  it('describes each kind of change', () => {
    const t = planTransitions(INITIAL_STATE, { ...NEW_SAFE, replicas: 4, indexPresent: true, pgBouncer: true, poolPerReplica: 12, restartEveryMin: 5, paymentProvider: 'secondary', postgresMaxConnections: 150 });
    expect(t.map((x) => x.kind).sort()).toEqual(['config-rollout', 'index-build', 'postgres-restart', 'provider-switch', 'restart-schedule', 'rolling-deploy', 'scale', 'sidecar']);
    expect(planTransitions(INITIAL_STATE, INITIAL_STATE)).toEqual([]);
  });
});

describe('rolling deploy', () => {
  it('replaces pods one at a time, never dropping below the desired count, with new names and versions', async () => {
    const h = makeHarness({ state: LEGACY });
    await h.run(1);
    const before = h.engine.topology.pods.map((p) => p.name);
    const deployAt = h.now();
    const transitions = h.engine.applyState(INITIAL_STATE);
    expect(transitions.map((t) => t.kind)).toContain('rolling-deploy');
    await h.run(3);

    const avail = metric(h.sink, { name: 'k8s.deployment.available' }).filter((p) => p.timeMs > deployAt);
    expect(Math.min(...avail.map((p) => p.value!))).toBeGreaterThanOrEqual(2);
    const pods = h.engine.topology.pods.filter((p) => p.phase !== 'gone');
    expect(pods).toHaveLength(2);
    expect(pods.every((p) => p.spec.version === '2026.11.2')).toBe(true);
    expect(pods.some((p) => before.includes(p.name))).toBe(false);

    // Both versions served at the same time for a while (pod by pod).
    const versionsAt = new Map<number, Set<string>>();
    for (const p of metric(h.sink, { name: 'v8js.memory.heap.used' }).filter((p) => p.timeMs > deployAt)) {
      if (!versionsAt.has(p.timeMs)) versionsAt.set(p.timeMs, new Set());
      versionsAt.get(p.timeMs)!.add(p.resource.version);
    }
    expect([...versionsAt.values()].some((s) => s.size === 2)).toBe(true);
    // Never more than desired + surge pods emitting at once.
    for (const [t] of versionsAt) {
      const n = metric(h.sink, { name: 'v8js.memory.heap.used' }).filter((p) => p.timeMs === t).length;
      expect(n).toBeLessThanOrEqual(3);
    }

    const ev = logsOf(h.sink, 'k8s-events').filter((l) => l.timeMs >= deployAt);
    expect(ev.filter((l) => l.body.startsWith('Scaled up replica set'))).toHaveLength(2);
    expect(ev.filter((l) => l.body.startsWith('Scaled down replica set'))).toHaveLength(2);
    expect(ev.some((l) => l.body.includes('Started container shop-api'))).toBe(true);
  });

  it('takes 4 replicas about twice as long as 2', async () => {
    const run = async (replicas: number) => {
      const h = makeHarness({ state: { ...LEGACY, replicas } });
      await h.run(1);
      const at = h.now();
      h.engine.applyState({ ...INITIAL_STATE, replicas });
      let s = 0;
      while (h.engine.topology.pods.filter((p) => p.phase !== 'gone').some((p) => p.spec.version !== '2026.11.2') && s < 600) {
        await h.run(0.25);
        s += 15;
      }
      return h.now() - at;
    };
    const two = await run(2);
    const four = await run(4);
    expect(four).toBeGreaterThan(1.6 * two);
    expect(four).toBeLessThan(2.6 * two);
  });
});

describe('memory defect', () => {
  it('first OOMKilled 4-6 minutes after the deploy at 512 MiB', async () => {
    const m = await minutesToFirstOom(512, 12);
    expect(m).not.toBeNull();
    expect(m!).toBeGreaterThan(4);
    expect(m!).toBeLessThan(6);
  });

  it('is noticeably later at 2 GiB', async () => {
    const small = await minutesToFirstOom(512, 12);
    const big = await minutesToFirstOom(2048, 60);
    expect(big).not.toBeNull();
    expect(big!).toBeGreaterThan(3 * small!);
  });

  it('heap rises steadily per pod, GC time rises, restarts count up and counters reset', async () => {
    const h = makeHarness({ state: INITIAL_STATE, scenario: 'incident-1' });
    await h.run(6);
    const pods = h.engine.topology.pods;
    const pod = pods[0]!;
    const heap = metric(h.sink, { name: 'v8js.memory.heap.used', instance: pod.name });
    const early = heap.filter((p) => p.timeMs < h.now() - 5 * 60_000 + 60_000).map((p) => p.value!);
    expect(early.length).toBeGreaterThan(3);
    const first = heap[0]!.value!;
    const peak = Math.max(...heap.map((p) => p.value!));
    expect(peak).toBeGreaterThan(first * 2.2);

    // GC time per second in the first container's life: low at the start, much higher just before it dies.
    const gc = metric(h.sink, { name: 'v8js.gc.duration', instance: pod.name, attrs: { 'v8js.gc.type': 'major' } }).filter((p) => p.startMs === heap[0]!.startMs);
    const rate = (pts: typeof gc) => (pts[pts.length - 1]!.hist!.sum - pts[0]!.hist!.sum) / ((pts[pts.length - 1]!.timeMs - pts[0]!.timeMs) / 1000);
    expect(gc.length).toBeGreaterThan(30);
    expect(rate(gc.slice(-12))).toBeGreaterThan(3 * rate(gc.slice(0, 12)));

    const restarts = metric(h.sink, { name: 'k8s.container.restarts', instance: pod.name });
    expect(Math.max(...restarts.map((p) => p.value!))).toBeGreaterThanOrEqual(1);
    // After the OOM the cumulative start time changes and the heap starts low again.
    const starts = new Set(heap.map((p) => p.startMs));
    expect(starts.size).toBeGreaterThanOrEqual(2);
    const warn = logsOf(h.sink, 'k8s-events', 'OOMKilled');
    expect(warn.length).toBeGreaterThan(0);
    expect(warn[0]!.severity).toBe('WARN');
  });

  it('does not grow without the defect', async () => {
    const h = makeHarness({ state: LEGACY, scenario: 'incident-1' });
    await h.run(1);
    h.engine.applyState(NEW_SAFE);
    await h.run(14);
    expect(logsOf(h.sink, 'k8s-events', 'OOMKilled')).toHaveLength(0);
    const pod = h.engine.topology.pods.find((p) => p.phase === 'ready')!;
    const heap = metric(h.sink, { name: 'v8js.memory.heap.used', instance: pod.name }).map((p) => p.value!);
    expect(Math.max(...heap)).toBeLessThan(Math.min(...heap) * 1.5);
  });
});

describe('scaling, config rollout and scheduled restarts', () => {
  it('adds pods that become ready after ~20 s, and terminates extras', async () => {
    const h = makeHarness({ state: LEGACY });
    await h.run(1);
    const at = h.now();
    h.engine.applyState({ ...LEGACY, replicas: 4 });
    await h.run(0.2);
    expect(h.engine.topology.pods.filter((p) => p.phase !== 'gone')).toHaveLength(4);
    expect(h.engine.topology.pods.filter((p) => p.phase === 'ready')).toHaveLength(2);
    await h.run(0.5);
    expect(h.engine.topology.pods.filter((p) => p.phase === 'ready')).toHaveLength(4);
    const readyDelay = Math.max(...h.engine.topology.pods.map((p) => p.readyMs)) - at;
    expect(readyDelay).toBeGreaterThan(15_000);
    expect(readyDelay).toBeLessThan(30_000);

    h.engine.applyState(LEGACY);
    await h.run(0.5);
    expect(h.engine.topology.pods.filter((p) => p.phase !== 'gone')).toHaveLength(2);
  });

  it('config rollout reaches pods one by one without restarting them', async () => {
    const h = makeHarness({ state: { ...LEGACY, replicas: 4 } });
    await h.run(1);
    const names = h.engine.topology.pods.map((p) => p.name);
    h.engine.applyState({ ...LEGACY, replicas: 4, poolPerReplica: 12, sqlTimeoutSec: 15 });
    expect(h.engine.topology.pods.every((p) => p.config.poolPerReplica === 20)).toBe(true);
    await h.run(0.25);
    const mid = h.engine.topology.pods.filter((p) => p.config.poolPerReplica === 12).length;
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(4);
    await h.run(0.5);
    expect(h.engine.topology.pods.every((p) => p.config.poolPerReplica === 12 && p.config.sqlTimeoutSec === 15)).toBe(true);
    expect(h.engine.topology.pods.map((p) => p.name)).toEqual(names);
    expect(h.engine.topology.pods.every((p) => p.restarts === 0)).toBe(true);
  });

  it('rolling restart every 5 minutes replaces every pod, first one 5 minutes after it is applied', async () => {
    const h = makeHarness({ state: LEGACY });
    await h.run(1);
    const at = h.now();
    h.engine.applyState({ ...LEGACY, restartEveryMin: 5 });
    await h.run(4.5);
    expect(logsOf(h.sink, 'k8s-events', 'Rolling restart triggered by CronJob')).toHaveLength(0);
    await h.run(7);
    const marks = logsOf(h.sink, 'k8s-events', 'Rolling restart triggered by CronJob').map((l) => (l.timeMs - at) / 60_000);
    expect(marks).toHaveLength(2);
    expect(marks[0]!).toBeCloseTo(5, 1);
    expect(marks[1]!).toBeCloseTo(10, 1);
  });
});
