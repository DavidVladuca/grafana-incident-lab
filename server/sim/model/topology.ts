// Pods, ReplicaSets, rolling deploys, scaling, config rollouts, scheduled restarts and container crashes.
// The generator executes exactly the state it is given; the design's manifest rules are step 3's job.

import type { SystemState } from '../../../src/sim/contract.ts';
import { MetricRegistry } from '../emit/registry.ts';
import type { LogRecord, ResourceDesc } from '../emit/types.ts';
import { CAL } from '../calibration.ts';
import { displayVersion } from '../releases.ts';
import type { IdGen } from '../util/ids.ts';
import type { Rng } from '../util/rng.ts';
import { CONFIG_FIELDS, configOf, infraOf, type Pod, type PodConfig, type PodSpec, type RuntimeState, type Transition } from './runtime.ts';

const MiB = 1024 * 1024;
const NAMESPACE = 'wintergear';
export const DEPLOYMENT = 'shop-api';

/** Minimal timed-event queue. Events run in time order, ties in insertion order. */
export class Timeline {
  private q: { t: number; seq: number; fn: () => void }[] = [];
  private seq = 0;
  /** Time of the event currently running (or the last one that ran). */
  now = 0;

  schedule(t: number, fn: () => void): void {
    const e = { t, seq: this.seq++, fn };
    let i = this.q.length;
    while (i > 0 && this.q[i - 1]!.t > t) i--;
    this.q.splice(i, 0, e);
  }

  runUntil(t: number): void {
    while (this.q.length && this.q[0]!.t <= t) {
      const e = this.q.shift()!;
      this.now = e.t;
      e.fn();
    }
    this.now = t;
  }

  get size(): number {
    return this.q.length;
  }
}

export interface K8sEvent {
  type: 'Normal' | 'Warning';
  reason: string;
  kind: string;
  name: string;
  message: string;
}

export interface TopologyCtx {
  timeline: Timeline;
  ids: IdGen;
  rng: Rng;
  /** Pod-level jitter stream (heap noise etc.). */
  emitEvent: (timeMs: number, e: K8sEvent) => void;
  emitLog: (l: LogRecord) => void;
  /** Called when a pod ends or crashes, so in-flight requests can be aborted. */
  onPodEnded: (pod: Pod, atMs: number, reason: 'terminated' | 'crashed') => void;
}

/** Pure: what changes between two states, and how it plays out. */
export function planTransitions(prev: SystemState, next: SystemState): Transition[] {
  const out: Transition[] = [];
  const changed = (...fs: (keyof SystemState)[]) => fs.filter((f) => prev[f] !== next[f]) as string[];

  const deploy = changed('release', 'memoryMiB', 'memoryLeak');
  if (deploy.length) {
    out.push({
      kind: 'rolling-deploy',
      fields: deploy,
      description: `new ReplicaSet; ${next.replicas} pods replaced one at a time (surge ${CAL.topology.maxSurge}), service.version switches pod by pod`,
      durationSec: next.replicas * (CAL.topology.podStartSec + CAL.topology.readySecDeploy + CAL.topology.terminationGraceSec),
    });
  }
  const scale = changed('replicas');
  if (scale.length) {
    out.push({
      kind: 'scale',
      fields: scale,
      description: next.replicas > prev.replicas ? `${next.replicas - prev.replicas} pod(s) added, ready after ~${CAL.topology.readySecScale}s` : `${prev.replicas - next.replicas} pod(s) terminated`,
      durationSec: CAL.topology.podStartSec + CAL.topology.readySecScale,
    });
  }
  if (!prev.indexPresent && next.indexPresent) {
    out.push({ kind: 'index-build', fields: ['indexPresent'], description: 'CREATE INDEX CONCURRENTLY: extra Postgres CPU and I/O, then index scans', durationSec: (CAL.topology.indexBuildSec[0] + CAL.topology.indexBuildSec[1]) / 2 });
  } else if (prev.indexPresent && !next.indexPresent) {
    out.push({ kind: 'index-build', fields: ['indexPresent'], description: 'index dropped; scans become sequential', durationSec: 1 });
  }
  const pg = changed('postgresMaxConnections', 'dbSize');
  if (pg.length) out.push({ kind: 'postgres-restart', fields: pg, description: 'Postgres restart or failover blip: connection errors, then new limits', durationSec: (CAL.topology.pgBlipSec[0] + CAL.topology.pgBlipSec[1]) / 2 });
  const side = changed('pgBouncer', 'cache');
  if (side.length) out.push({ kind: 'sidecar', fields: side, description: 'instance added or removed; a new cache starts cold', durationSec: CAL.topology.sidecarStartSec });
  const cfg = (CONFIG_FIELDS as readonly (keyof SystemState)[]).filter((f) => prev[f] !== next[f]) as string[];
  if (cfg.length) out.push({ kind: 'config-rollout', fields: cfg, description: `configuration reaches pods one by one over ~${CAL.topology.configRolloutSec}s, no restarts`, durationSec: CAL.topology.configRolloutSec });
  if (prev.restartEveryMin !== next.restartEveryMin) {
    out.push({ kind: 'restart-schedule', fields: ['restartEveryMin'], description: next.restartEveryMin === null ? 'rolling-restart schedule removed' : `rolling restart every ${next.restartEveryMin} min, first one in ${next.restartEveryMin} min`, durationSec: 0 });
  }
  if (prev.paymentProvider !== next.paymentProvider) out.push({ kind: 'provider-switch', fields: ['paymentProvider'], description: 'new payment calls go to the other provider within one tick', durationSec: 0 });
  return out;
}

export function specOf(state: SystemState, rsHash: string): PodSpec {
  return { rsHash, release: state.release, leaky: state.memoryLeak && state.release === 'new-leaky', memoryMiB: state.memoryMiB, version: displayVersion(state.release) };
}

export class Topology {
  readonly rt: RuntimeState;
  private ctx: TopologyCtx;
  /** Configuration given to pods created from now on. */
  currentConfig: PodConfig;

  constructor(ctx: TopologyCtx, state: SystemState, startMs: number) {
    this.ctx = ctx;
    this.currentConfig = configOf(state);
    const spec = specOf(state, ctx.ids.replicaSetHash());
    this.rt = {
      pods: [],
      deployment: { name: DEPLOYMENT, desired: state.replicas, spec, replicaSets: [{ rsHash: spec.rsHash, version: spec.version, createdMs: startMs }] },
      restartSchedule: null,
      configRevision: 1,
      infra: infraOf(state, startMs),
      db: { cpuQueue: 0, waitMs: 0, lockWaitMs: 0, cpuRho: 0 },
      pb: { queue: 0, waitMs: 0 },
      reconciliationPending: 0,
    };
    // The system was already running when the run starts: pods are old, ready, and have not leaked yet.
    for (let i = 0; i < state.replicas; i++) {
      const p = this.newPod(spec, configOf(state), startMs - 3_600_000);
      p.startedMs = startMs - 3_600_000;
      p.readyMs = p.startedMs;
      p.phase = 'ready';
      p.registry.reset(p.startedMs);
    }
    if (state.restartEveryMin !== null) {
      this.rt.restartSchedule = { everyMin: state.restartEveryMin, nextMs: startMs + state.restartEveryMin * 60_000 };
      this.scheduleCron(this.rt.restartSchedule.nextMs);
    }
  }

  get pods(): Pod[] {
    return this.rt.pods;
  }

  private rsName(spec: { rsHash: string }): string {
    return `${DEPLOYMENT}-${spec.rsHash}`;
  }

  private resourceFor(name: string, spec: PodSpec): ResourceDesc {
    return {
      service: DEPLOYMENT,
      version: spec.version,
      instance: name,
      extra: { 'k8s.namespace.name': NAMESPACE, 'k8s.deployment.name': DEPLOYMENT, 'k8s.pod.name': name, 'k8s.container.name': 'shop-api' },
    };
  }

  private newPod(spec: PodSpec, config: PodConfig, createdMs: number): Pod {
    const name = `${this.rsName(spec)}-${this.ctx.ids.podSuffix()}`;
    const resource = this.resourceFor(name, spec);
    const base = CAL.memory.heapBaseMiB[spec.release] * MiB * (1 + 0.03 * this.ctx.rng.normal());
    const pod: Pod = {
      name,
      spec,
      config: { ...config },
      resource,
      registry: new MetricRegistry(resource, createdMs),
      phase: 'starting',
      createdMs,
      startedMs: createdMs,
      readyMs: createdMs,
      restarts: 0,
      crashStreak: 0,
      heap: { baseBytes: base, leakedBytes: 0, usedBytes: base, limitBytes: (spec.memoryMiB - CAL.memory.heapLimitHeadroomMiB) * MiB, workingSetBytes: base },
      gc: { share: CAL.memory.gcShareBase, lastMajorPauseMs: 0 },
      served: 0,
      queues: { pool: 0, loop: 0 },
      breaker: { state: 0, openedAtMs: 0, calls: 0, failures: 0 },
      admission: { tokens: 1e9, lastMs: createdMs },
    };
    this.rt.pods.push(pod);
    return pod;
  }

  alive(): Pod[] {
    return this.rt.pods.filter((p) => p.phase !== 'terminating' && p.phase !== 'gone');
  }

  /** True while the pod can receive traffic. */
  isReady(p: Pod): boolean {
    return p.phase === 'ready';
  }

  /** Drop pods that ended before the given time. */
  prune(beforeMs: number): void {
    this.rt.pods = this.rt.pods.filter((p) => !(p.phase === 'gone' && (p.endMs ?? 0) < beforeMs));
  }

  // ------------------------------------------------------------------ apply

  /** Apply a new state at `now`: update the deployment and schedule every transition. */
  apply(prev: SystemState, next: SystemState, now: number): Transition[] {
    const transitions = planTransitions(prev, next);
    const dep = this.rt.deployment;
    const t = this.ctx.timeline;

    const newSpec = prev.release !== next.release || prev.memoryMiB !== next.memoryMiB || prev.memoryLeak !== next.memoryLeak;
    if (newSpec) {
      dep.spec = specOf(next, this.ctx.ids.replicaSetHash());
      dep.replicaSets.push({ rsHash: dep.spec.rsHash, version: dep.spec.version, createdMs: now });
    }
    dep.desired = next.replicas;

    if (transitions.some((x) => x.kind === 'config-rollout')) {
      this.rt.configRevision++;
      const cfg = configOf(next);
      const pods = this.alive();
      this.ctx.emitEvent(now, { type: 'Normal', reason: 'ConfigRollout', kind: 'Deployment', name: DEPLOYMENT, message: `Rolling out configuration revision ${this.rt.configRevision} to ${pods.length} pod(s)` });
      pods.forEach((p, i) => {
        const at = now + ((i + 1) / (pods.length + 1)) * CAL.topology.configRolloutSec * 1000;
        t.schedule(at, () => {
          p.config = { ...cfg };
          this.ctx.emitEvent(at, { type: 'Normal', reason: 'ConfigApplied', kind: 'Pod', name: p.name, message: `Applied configuration revision ${this.rt.configRevision}` });
        });
      });
    }
    // Pods created later take the configuration of the state at that time.
    this.currentConfig = configOf(next);

    if (prev.restartEveryMin !== next.restartEveryMin) {
      this.rt.restartSchedule = next.restartEveryMin === null ? null : { everyMin: next.restartEveryMin, nextMs: now + next.restartEveryMin * 60_000 };
      if (this.rt.restartSchedule) this.scheduleCron(this.rt.restartSchedule.nextMs);
      const every = next.restartEveryMin;
      this.ctx.emitEvent(now, { type: 'Normal', reason: every === null ? 'CronJobDeleted' : 'CronJobScheduled', kind: 'CronJob', name: 'shop-api-restart', message: every === null ? 'Deleted CronJob shop-api-restart' : `Scheduled CronJob shop-api-restart: rolling restart every ${every} min` });
    }

    this.reconcile(now);
    return transitions;
  }

  private scheduleCron(at: number): void {
    const sched = this.rt.restartSchedule;
    if (!sched) return;
    const everyMin = sched.everyMin;
    this.ctx.timeline.schedule(at, () => {
      const s = this.rt.restartSchedule;
      if (!s || s.everyMin !== everyMin || s.nextMs !== at) return; // schedule was replaced
      this.ctx.emitEvent(at, { type: 'Normal', reason: 'SuccessfulCreate', kind: 'CronJob', name: 'shop-api-restart', message: 'Created job shop-api-restart-' + this.ctx.ids.podSuffix() });
      this.ctx.emitEvent(at, { type: 'Normal', reason: 'RollingRestart', kind: 'Deployment', name: DEPLOYMENT, message: 'Rolling restart triggered by CronJob shop-api-restart' });
      const dep = this.rt.deployment;
      dep.spec = { ...dep.spec, rsHash: this.ctx.ids.replicaSetHash() };
      dep.replicaSets.push({ rsHash: dep.spec.rsHash, version: dep.spec.version, createdMs: at });
      s.nextMs = at + s.everyMin * 60_000;
      this.reconcile(at);
      this.scheduleCron(s.nextMs);
    });
  }

  // -------------------------------------------------------------- reconcile

  /** Bring the set of pods in line with the deployment: surge new pods, retire old ones, scale. */
  reconcile(now: number): void {
    const dep = this.rt.deployment;
    const alive = this.alive();
    const target = dep.spec.rsHash;
    const newPods = alive.filter((p) => p.spec.rsHash === target);
    const oldPods = alive.filter((p) => p.spec.rsHash !== target);

    // Scale or surge up.
    const cap = dep.desired + (oldPods.length > 0 ? CAL.topology.maxSurge : 0);
    let count = alive.length;
    let created = newPods.length;
    while (created < dep.desired && count < cap) {
      this.createPod(dep.spec, now, oldPods.length > 0 ? 'deploy' : 'scale');
      created++;
      count++;
    }

    // Retire old pods while availability stays at the desired level (maxUnavailable 0).
    let ready = this.alive().filter((p) => this.isReady(p)).length;
    const retire = [...oldPods].sort((a, b) => Number(this.isReady(a)) - Number(this.isReady(b)) || a.createdMs - b.createdMs);
    for (const p of retire) {
      const wasReady = this.isReady(p);
      if (wasReady && ready - 1 < dep.desired) break;
      this.drainPod(p, now, 'rollout');
      if (wasReady) ready--;
    }

    // Scale down surplus current pods (not-ready first, youngest first).
    const current = this.alive().filter((p) => p.spec.rsHash === target);
    const surplus = current.length - dep.desired;
    if (surplus > 0 && oldPods.every((p) => p.phase === 'terminating' || p.phase === 'gone') ) {
      const victims = [...current].sort((a, b) => Number(this.isReady(a)) - Number(this.isReady(b)) || b.createdMs - a.createdMs).slice(0, surplus);
      for (const p of victims) this.drainPod(p, now, 'scale');
    }
  }

  private podCountOfRs(rsHash: string): number {
    return this.alive().filter((p) => p.spec.rsHash === rsHash).length;
  }

  private createPod(spec: PodSpec, now: number, mode: 'deploy' | 'scale'): Pod {
    const cfg = this.currentConfig;
    const p = this.newPod(spec, cfg, now);
    p.startedMs = now + CAL.topology.podStartSec * 1000;
    p.readyMs = p.startedMs + (mode === 'deploy' ? CAL.topology.readySecDeploy : CAL.topology.readySecScale) * 1000;
    p.phase = 'starting';
    p.registry.reset(p.startedMs);
    const rs = this.rsName(spec);
    const n = this.podCountOfRs(spec.rsHash);
    const t = this.ctx.timeline;
    this.ctx.emitEvent(now, { type: 'Normal', reason: 'ScalingReplicaSet', kind: 'Deployment', name: DEPLOYMENT, message: `Scaled up replica set ${rs} from ${n - 1} to ${n}` });
    this.ctx.emitEvent(now, { type: 'Normal', reason: 'SuccessfulCreate', kind: 'ReplicaSet', name: rs, message: `Created pod: ${p.name}` });
    this.ctx.emitEvent(now + 200, { type: 'Normal', reason: 'Scheduled', kind: 'Pod', name: p.name, message: `Successfully assigned ${NAMESPACE}/${p.name} to node-${1 + (p.name.charCodeAt(p.name.length - 1) % 3)}` });
    t.schedule(p.startedMs - 800, () => {
      this.ctx.emitEvent(p.startedMs - 800, { type: 'Normal', reason: 'Pulled', kind: 'Pod', name: p.name, message: `Container image "registry.wintergear.example/shop-api:${spec.version}" already present on machine and can be accessed by the pod` });
      this.ctx.emitEvent(p.startedMs - 400, { type: 'Normal', reason: 'Created', kind: 'Pod', name: p.name, message: 'Container created' });
    });
    t.schedule(p.startedMs, () => {
      this.ctx.emitEvent(p.startedMs, { type: 'Normal', reason: 'Started', kind: 'Pod', name: p.name, message: 'Container started' });
    });
    t.schedule(p.readyMs, () => {
      if (p.phase === 'starting') {
        p.phase = 'ready';
        this.reconcile(p.readyMs);
      }
    });
    return p;
  }

  private drainPod(p: Pod, now: number, _reason: 'rollout' | 'scale'): void {
    if (p.phase === 'terminating' || p.phase === 'gone') return;
    const wasDown = p.phase === 'down';
    p.phase = 'terminating';
    p.drainMs = now;
    const rs = this.rsName(p.spec);
    const left = this.alive().filter((q) => q.spec.rsHash === p.spec.rsHash).length;
    this.ctx.emitEvent(now, { type: 'Normal', reason: 'ScalingReplicaSet', kind: 'Deployment', name: DEPLOYMENT, message: `Scaled down replica set ${rs} from ${left + 1} to ${left}` });
    this.ctx.emitEvent(now, { type: 'Normal', reason: 'Killing', kind: 'Pod', name: p.name, message: 'Stopping container shop-api' });
    const endAt = now + (wasDown ? 0 : CAL.topology.terminationGraceSec * 1000);
    this.ctx.timeline.schedule(endAt, () => {
      p.phase = 'gone';
      if (p.endMs === undefined || p.endMs > endAt) p.endMs = endAt;
      this.ctx.onPodEnded(p, endAt, 'terminated');
      this.reconcile(endAt);
    });
  }

  // ----------------------------------------------------------- container crash

  /** The container exceeded its memory limit at `atMs`. */
  oomKill(p: Pod, atMs: number): void {
    p.phase = 'down';
    p.endMs = atMs;
    p.lastOom = { atMs };
    this.ctx.onPodEnded(p, atMs, 'crashed');
    const limit = p.spec.memoryMiB;
    this.ctx.emitEvent(atMs, { type: 'Warning', reason: 'OOMKilling', kind: 'Node', name: `node-${1 + (p.name.charCodeAt(p.name.length - 1) % 3)}`, message: `Memory cgroup out of memory: Killed process ${this.ctx.ids.pid()} (node) total-vm:${Math.round(limit * 2.3 * 1024)}kB, anon-rss:${Math.round(limit * 0.98 * 1024)}kB, limit ${limit}MiB` });
    this.ctx.emitEvent(atMs, { type: 'Warning', reason: 'OOMKilled', kind: 'Pod', name: p.name, message: `Container shop-api was OOMKilled (exit code 137), memory limit ${limit}Mi` });
    const ranSec = (atMs - p.startedMs) / 1000;
    p.crashStreak = ranSec >= CAL.topology.backoffResetSec ? 1 : p.crashStreak + 1;
    const delays = CAL.topology.restartBackoffSec;
    const delaySec = delays[Math.min(p.crashStreak - 1, delays.length - 1)]!;
    const restartAt = atMs + delaySec * 1000;
    if (p.crashStreak > 1) this.ctx.emitEvent(atMs + 500, { type: 'Warning', reason: 'BackOff', kind: 'Pod', name: p.name, message: `Back-off restarting failed container shop-api in pod ${p.name}_${NAMESPACE}` });
    this.ctx.timeline.schedule(restartAt, () => {
      if (p.phase !== 'down') return; // pod was removed meanwhile
      p.restarts++;
      p.startedMs = restartAt;
      p.readyMs = restartAt + CAL.topology.readySecRestart * 1000;
      p.endMs = undefined;
      p.phase = 'starting';
      p.heap.leakedBytes = 0;
      p.heap.baseBytes = CAL.memory.heapBaseMiB[p.spec.release] * MiB * (1 + 0.03 * this.ctx.rng.normal());
      p.heap.usedBytes = p.heap.baseBytes;
      p.heap.workingSetBytes = p.heap.baseBytes;
      p.gc = { share: CAL.memory.gcShareBase, lastMajorPauseMs: 0 };
      p.served = 0;
      p.queues = { pool: 0, loop: 0 };
      p.breaker = { state: 0, openedAtMs: 0, calls: 0, failures: 0 };
      p.registry.reset(restartAt);
      this.ctx.emitEvent(restartAt, { type: 'Normal', reason: 'Pulled', kind: 'Pod', name: p.name, message: `Container image "registry.wintergear.example/shop-api:${p.spec.version}" already present on machine and can be accessed by the pod` });
      this.ctx.emitEvent(restartAt, { type: 'Normal', reason: 'Started', kind: 'Pod', name: p.name, message: 'Container started' });
      this.ctx.timeline.schedule(p.readyMs, () => {
        if (p.phase === 'starting' && p.startedMs === restartAt) {
          p.phase = 'ready';
          this.reconcile(p.readyMs);
        }
      });
    });
  }
}
