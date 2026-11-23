// The tick loop. One Engine is one run: its own seed, clock position, SystemState, Scenario and RuntimeState.
// The engine decides behaviour only from SystemState, Scenario and RuntimeState. It never reads design node IDs.

import { validateScenario, validateState, type Scenario, type SystemState } from '../../src/sim/contract.ts';
import { CAL, MIB } from './calibration.ts';
import { deploymentMetrics, recordPodMetrics } from './emit/podMetrics.ts';
import type { LogRecord, ResourceDesc, Sink } from './emit/types.ts';
import { stepMemory } from './model/memory.ts';
import type { Pod, Transition } from './model/runtime.ts';
import { Timeline, Topology, type K8sEvent } from './model/topology.ts';
import { ROUTES, Traffic } from './model/traffic.ts';
import { IdGen } from './util/ids.ts';
import { Rng } from './util/rng.ts';

export interface EngineOptions {
  seed: string | number;
  runId: string;
  state: SystemState;
  scenario: Scenario;
  /** Run start (ms); aligned to the tick grid by the caller. */
  startMs: number;
  sink: Sink;
}

const EVENT_SOURCE: ResourceDesc = { service: 'k8s-events', version: '1.31.4', instance: 'event-exporter-0' };

export class Engine {
  readonly runId: string;
  readonly seed: string;
  readonly startMs: number;
  state: SystemState;
  scenario: Scenario;
  readonly sink: Sink;
  readonly timeline = new Timeline();
  readonly topology: Topology;
  /** End of the last completed tick. */
  lastTickEnd: number;
  transitionLog: { atMs: number; transitions: Transition[] }[] = [];
  private traffic: Traffic;
  private rngHeap: Rng;
  private ids: IdGen;
  private logs: LogRecord[] = [];
  private lastRates = { total: 0 };
  private lastSample = new Map<string, { cpuCores: number; rps: number }>();

  constructor(opts: EngineOptions) {
    this.runId = opts.runId;
    this.seed = String(opts.seed);
    this.startMs = opts.startMs;
    this.lastTickEnd = opts.startMs;
    this.state = opts.state;
    this.scenario = opts.scenario;
    this.sink = opts.sink;
    const root = new Rng(this.seed);
    this.traffic = new Traffic(root.fork('traffic'));
    this.rngHeap = root.fork('heap');
    this.ids = new IdGen(root.fork('ids'));
    this.topology = new Topology(
      {
        timeline: this.timeline,
        ids: this.ids,
        rng: root.fork('topology'),
        emitEvent: (t, e) => this.k8sEvent(t, e),
        emitLog: (l) => this.logs.push(l),
        onPodEnded: () => {},
      },
      opts.state,
      opts.startMs,
    );
  }

  private k8sEvent(timeMs: number, e: K8sEvent): void {
    this.logs.push({
      resource: EVENT_SOURCE,
      timeMs,
      severity: e.type === 'Warning' ? 'WARN' : 'INFO',
      body: e.message,
      attrs: { 'k8s.namespace.name': 'wintergear', 'k8s.event.reason': e.reason, 'k8s.event.type': e.type, 'k8s.object.kind': e.kind, 'k8s.object.name': e.name },
    });
  }

  // ------------------------------------------------------------ control

  /** Apply a full new state. Returns the planned transitions. */
  applyState(next: SystemState, atMs = this.lastTickEnd): Transition[] {
    const v = validateState(next);
    if (!v.ok) throw new Error(`invalid state: ${v.errors.join('; ')}`);
    const prev = this.state;
    this.state = v.value;
    const transitions = this.topology.apply(prev, v.value, atMs);
    this.transitionLog.push({ atMs, transitions });
    if (this.transitionLog.length > 20) this.transitionLog.shift();
    return transitions;
  }

  applyScenario(next: Scenario): void {
    const v = validateScenario(next);
    if (!v.ok) throw new Error(`invalid scenario: ${v.errors.join('; ')}`);
    this.scenario = v.value;
  }

  // ----------------------------------------------------------- ticking

  /** Run every full tick up to `nowMs`. Flushes to the sink every `flushEvery` ticks. */
  async advanceTo(nowMs: number, flushEvery = 1): Promise<void> {
    const dt = CAL.tickSec * 1000;
    let n = 0;
    while (this.lastTickEnd + dt <= nowMs) {
      this.tick(this.lastTickEnd, this.lastTickEnd + dt);
      this.lastTickEnd += dt;
      if (++n % flushEvery === 0) await this.sink.flush();
    }
    if (n % flushEvery !== 0) await this.sink.flush();
  }

  private tick(t0: number, t1: number): void {
    const dtMs = t1 - t0;
    const dtSec = dtMs / 1000;
    this.timeline.runUntil(t1);
    this.topology.prune(t0 - 60_000);

    const rates = this.traffic.rates((t0 - this.startMs) / 1000, this.scenario);
    const totalRps = ROUTES.reduce((s, r) => s + rates[r], 0);
    this.lastRates = { total: totalRps };

    // Who can serve traffic in this window, and for how long.
    const pods = [...this.topology.pods];
    const win = new Map<Pod, number>();
    let totalWin = 0;
    for (const p of pods) {
      const a = Math.max(t0, p.readyMs);
      const b = Math.min(t1, p.drainMs ?? Infinity, p.endMs ?? Infinity);
      const w = Math.max(0, b - a);
      win.set(p, w);
      totalWin += w;
    }

    const available = this.topology.alive().filter((p) => p.phase === 'ready').length;
    for (const p of pods) {
      const w = win.get(p) ?? 0;
      const share = totalWin > 0 ? w / totalWin : 0;
      const requests = totalRps * dtSec * share;
      const rpsPod = w > 0 ? requests / (w / 1000) : 0;
      // A process that is not running (crashed, not started yet, ended) emits nothing.
      if (p.endMs !== undefined || p.startedMs > t1 || p.phase === 'down' || p.phase === 'gone') continue;
      const mem = stepMemory(p, requests, rpsPod * 0.25, Math.max(t0, p.readyMs), w, this.rngHeap);
      p.served += requests * mem.survivedFraction;
      if (mem.oomAtMs !== undefined) {
        this.topology.oomKill(p, mem.oomAtMs);
        continue;
      }
      const cpuMs = ROUTES.reduce((s, r) => s + rates[r] * share * CAL.cpu.msPerRequest[r], 0);
      const cpuCores = Math.min(CAL.cpu.podCores, 0.03 + cpuMs / 1000 + mem.gcShare);
      this.lastSample.set(p.name, { cpuCores, rps: rpsPod });
      recordPodMetrics(p, { mem, cpuCores });
      this.sink.metrics(p.registry.collect(t1));
    }

    this.sink.metrics(deploymentMetrics(this.topology.rt, available, t1, this.startMs));
    if (this.logs.length) {
      this.logs.sort((a, b) => a.timeMs - b.timeMs);
      this.sink.logs(this.logs);
      this.logs = [];
    }
  }

  // ------------------------------------------------------------- status

  status() {
    const rt = this.topology.rt;
    return {
      runId: this.runId,
      seed: this.seed,
      time: new Date(this.lastTickEnd).toISOString(),
      state: this.state,
      scenario: this.scenario,
      transitions: this.transitionLog.at(-1)?.transitions ?? [],
      runtime: {
        trafficRps: Math.round(this.lastRates.total),
        deployment: { desired: rt.deployment.desired, replicaSets: rt.deployment.replicaSets.map((r) => ({ name: `${rt.deployment.name}-${r.rsHash}`, version: r.version })) },
        restartSchedule: rt.restartSchedule ? { everyMin: rt.restartSchedule.everyMin, next: new Date(rt.restartSchedule.nextMs).toISOString() } : null,
        pods: this.topology.pods
          .filter((p) => p.phase !== 'gone')
          .map((p) => ({
            name: p.name,
            version: p.spec.version,
            release: p.spec.release,
            phase: p.phase,
            restarts: p.restarts,
            heapMiB: Math.round(p.heap.usedBytes / MIB),
            heapLimitMiB: Math.round(p.heap.limitBytes / MIB),
            ageSec: Math.round((this.lastTickEnd - p.startedMs) / 1000),
            gcShare: Math.round(p.gc.share * 1000) / 1000,
            cpuCores: this.lastSample.get(p.name)?.cpuCores ?? 0,
          })),
      },
    };
  }
}
