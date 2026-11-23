// The tick loop. One Engine is one run: its own seed, clock position, SystemState, Scenario and RuntimeState.
// The engine decides behaviour only from SystemState, Scenario and RuntimeState. It never reads design node IDs.
//
// Per tick: lifecycle events -> arrivals (new traffic + retries) -> memory/GC -> resource conditions ->
// simulateRequest() for every arrival -> flush finished requests into metrics, traces and logs -> gauges.

import { validateScenario, validateState, type Scenario, type SystemState } from '../../src/sim/contract.ts';
import { CAL, MIB } from './calibration.ts';
import { buildRequestLogs, POSTGRES_SOURCE } from './emit/logs.ts';
import { deploymentMetrics, recordPodMetrics } from './emit/podMetrics.ts';
import { recordAborted, recordPgRequest, recordPodRequest, phaseAt, DB_NAMESPACE } from './emit/requestMetrics.ts';
import { MetricRegistry } from './emit/registry.ts';
import { buildTrace } from './emit/traces.ts';
import type { LogRecord, ResourceDesc, Sink, SpanRecord } from './emit/types.ts';
import { stepMemory } from './model/memory.ts';
import { abortRec, resetSeq, simulateRequest, type Rec } from './model/request.ts';
import { PROVIDER_ADDRESS, solve, type Conditions, type PodCond } from './model/resources.ts';
import type { Pod, Transition } from './model/runtime.ts';
import { Timeline, Topology, type K8sEvent } from './model/topology.ts';
import { ROUTES, Traffic, type RouteId } from './model/traffic.ts';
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

interface Arrival {
  route: RouteId;
  startMs: number;
  attempt: number;
  afterAmbiguous: boolean;
  pod: Pod;
}

interface Retry {
  dueMs: number;
  route: RouteId;
  attempt: number;
  ambiguous: boolean;
}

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
  private rngArrive: Rng;
  private rngReq: Rng;
  private rngSample: Rng;
  private rngTrace: Rng;
  private traceIds: IdGen;
  private logs: LogRecord[] = [];
  private pending: Rec[] = [];
  private retryQueue: Retry[] = [];
  private pgRegistry: MetricRegistry;
  private errorTraceBudget = CAL.sampling.errorTraceCapPerTick;
  private lastRates = { total: 0 };
  private lastSample = new Map<string, { cpuCores: number; rps: number }>();
  private lastConditions: Conditions | null = null;
  private stats = { requests: 0, errors: 0, retries: 0 };

  constructor(opts: EngineOptions) {
    this.runId = opts.runId;
    this.seed = String(opts.seed);
    this.startMs = opts.startMs;
    this.lastTickEnd = opts.startMs;
    this.state = opts.state;
    this.scenario = opts.scenario;
    this.sink = opts.sink;
    resetSeq();
    const root = new Rng(this.seed);
    this.traffic = new Traffic(root.fork('traffic'));
    this.rngHeap = root.fork('heap');
    this.rngArrive = root.fork('arrivals');
    this.rngReq = root.fork('requests');
    this.rngSample = root.fork('sampling');
    this.rngTrace = root.fork('trace-shape');
    this.traceIds = new IdGen(root.fork('trace-ids'));
    this.pgRegistry = new MetricRegistry(POSTGRES_SOURCE, opts.startMs);
    this.topology = new Topology(
      {
        timeline: this.timeline,
        ids: new IdGen(root.fork('topology-ids')),
        rng: root.fork('topology'),
        emitEvent: (t, e) => this.k8sEvent(t, e),
        emitLog: (l) => this.logs.push(l),
        onPodEnded: (pod, at, reason) => this.onPodEnded(pod, at, reason),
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

  /** The process of a pod ended: everything still in flight on it is lost. */
  private onPodEnded(pod: Pod, atMs: number, _reason: 'terminated' | 'crashed'): void {
    for (const rec of this.pending) {
      if (rec.pod === pod && rec.endMs > atMs && !rec.aborted) {
        abortRec(rec, atMs);
        this.maybeTraceAbort(rec);
      }
    }
  }

  private maybeTraceAbort(rec: Rec): void {
    if (rec.traced) return;
    // Abandoned payment calls are what the restart evidence is about: keep those traces first.
    if (rec.payment && this.errorTraceBudget > 0) {
      rec.traced = true;
      this.errorTraceBudget--;
    } else if (this.errorTraceBudget > CAL.sampling.errorTraceCapPerTick / 2) {
      rec.traced = true;
      this.errorTraceBudget--;
    }
  }

  // ------------------------------------------------------------ control

  /** Apply a full new state. Returns the planned transitions. */
  applyState(next: SystemState, atMs = this.lastTickEnd): Transition[] {
    const v = validateState(next);
    if (!v.ok) throw new Error(`invalid state: ${v.errors.join('; ')}`);
    const prev = this.state;
    this.state = v.value;
    const transitions = this.topology.apply(prev, v.value, atMs);
    // Infrastructure transitions (index build, Postgres restart, cache, PgBouncer) take effect immediately
    // until item 5 plays them out.
    const infra = this.topology.rt.infra;
    infra.indexPresent = v.value.indexPresent;
    infra.postgresMaxConnections = v.value.postgresMaxConnections;
    infra.dbSize = v.value.dbSize;
    infra.pgBouncer = v.value.pgBouncer;
    infra.cache = v.value.cache;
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
    this.errorTraceBudget = CAL.sampling.errorTraceCapPerTick;
    this.timeline.runUntil(t1);
    this.topology.prune(t0 - 60_000);

    // ---- who can take traffic, and when
    const pods = [...this.topology.pods];
    const win = new Map<Pod, { a: number; b: number }>();
    const serving: Pod[] = [];
    let totalWin = 0;
    for (const p of pods) {
      const a = Math.max(t0, p.readyMs);
      const b = Math.min(t1, p.drainMs ?? Infinity, p.endMs ?? Infinity);
      if (b > a && p.phase !== 'down') {
        win.set(p, { a, b });
        serving.push(p);
        totalWin += b - a;
      }
    }
    const pickPod = (): Pod => {
      let u = this.rngArrive.float() * totalWin;
      for (const p of serving) {
        const w = win.get(p)!;
        u -= w.b - w.a;
        if (u <= 0) return p;
      }
      return serving[serving.length - 1]!;
    };

    // ---- arrivals: new traffic, then retries that fall due
    const rates = this.traffic.rates((t0 - this.startMs) / 1000, this.scenario);
    this.lastRates = { total: ROUTES.reduce((s, r) => s + rates[r], 0) };
    const arrivals: Arrival[] = [];
    this.retryQueue.sort((x, y) => x.dueMs - y.dueMs);
    const due: Retry[] = [];
    while (this.retryQueue.length && this.retryQueue[0]!.dueMs < t1) due.push(this.retryQueue.shift()!);
    if (serving.length) {
      for (const route of ROUTES) {
        const n = this.rngArrive.poisson(rates[route] * dtSec);
        for (let i = 0; i < n; i++) {
          const pod = pickPod();
          const w = win.get(pod)!;
          arrivals.push({ route, startMs: this.rngArrive.range(w.a, w.b), attempt: 1, afterAmbiguous: false, pod });
        }
      }
      for (const r of due) {
        const pod = pickPod();
        const w = win.get(pod)!;
        arrivals.push({ route: r.route, startMs: Math.min(w.b - 0.001, Math.max(w.a, r.dueMs)), attempt: r.attempt, afterAmbiguous: r.ambiguous, pod });
      }
    }

    // ---- memory and GC per running process; a pod that runs out of memory loses the arrivals after that
    const byPod = new Map<Pod, Arrival[]>();
    for (const a of arrivals) {
      const l = byPod.get(a.pod);
      if (l) l.push(a);
      else byPod.set(a.pod, [a]);
    }
    const memResults = new Map<Pod, ReturnType<typeof stepMemory>>();
    const inflightByPod = new Map<Pod, number>();
    for (const r of this.pending) inflightByPod.set(r.pod, (inflightByPod.get(r.pod) ?? 0) + 1);
    const rehome: Arrival[] = [];
    for (const p of pods) {
      if (p.endMs !== undefined || p.startedMs > t1 || p.phase === 'down' || p.phase === 'gone') continue;
      const w = win.get(p);
      const mine = byPod.get(p) ?? [];
      const mem = stepMemory(p, mine.length, inflightByPod.get(p) ?? 0, w?.a ?? t0, w ? w.b - w.a : 0, this.rngHeap);
      memResults.set(p, mem);
      p.served += mine.length * mem.survivedFraction;
      if (mem.oomAtMs !== undefined) {
        this.topology.oomKill(p, mem.oomAtMs);
        const keep: Arrival[] = [];
        for (const a of mine) (a.startMs <= mem.oomAtMs ? keep : rehome).push(a);
        byPod.set(p, keep);
        win.set(p, { a: w!.a, b: mem.oomAtMs });
      }
    }
    for (const a of rehome) {
      const others = serving.filter((p) => p.endMs === undefined && win.get(p) && win.get(p)!.b > a.startMs);
      if (!others.length) continue;
      const pod = others[Math.floor(this.rngArrive.float() * others.length)]!;
      a.pod = pod;
      a.startMs = Math.max(a.startMs, win.get(pod)!.a);
      byPod.get(pod)!.push(a);
    }

    // ---- resource conditions for this tick
    const podInputs = serving
      .filter((p) => byPod.has(p) || win.has(p))
      .map((pod) => {
        const w = win.get(pod)!;
        const secs = Math.max((w.b - w.a) / 1000, 0.001);
        const r = { products: 0, availability: 0, cart: 0, checkout: 0 } as Record<RouteId, number>;
        for (const a of byPod.get(pod) ?? []) r[a.route] += 1 / secs;
        return { pod, rates: r };
      });
    const cacheHit = this.topology.rt.infra.cache === 'naive-5min' ? CAL.cache.hitSteady : 0;
    const conds = solve({ pods: podInputs, rt: this.topology.rt, scenario: this.scenario, provider: this.state.paymentProvider, cacheHit, extraDbCores: 0, dtSec });
    this.lastConditions = conds;
    const condOf = new Map<Pod, PodCond>(conds.pods.map((c) => [c.pod, c]));

    // ---- simulate every arrival
    for (const a of arrivals) {
      const pc = condOf.get(a.pod);
      if (!pc) continue;
      const rec = simulateRequest(conds, pc, a.route, a.startMs, a.attempt, a.afterAmbiguous, this.rngReq);
      this.stats.requests++;
      rec.traced = this.rngSample.float() < CAL.sampling.traceHead;
      if (a.pod.endMs !== undefined && rec.endMs > a.pod.endMs && a.pod.endMs >= rec.startMs) abortRec(rec, a.pod.endMs);
      if (rec.aborted) this.maybeTraceAbort(rec);
      else if (!rec.traced && rec.status >= 500 && this.errorTraceBudget > 0) {
        rec.traced = true;
        this.errorTraceBudget--;
      }
      this.pending.push(rec);
    }

    // ---- flush what finished
    const done: Rec[] = [];
    const rest: Rec[] = [];
    for (const r of this.pending) (r.endMs <= t1 ? done : rest).push(r);
    this.pending = rest;
    done.sort((x, y) => x.endMs - y.endMs || x.seq - y.seq);
    const spans: SpanRecord[] = [];
    const callsByPod = new Map<Pod, { calls: number; failures: number }>();
    for (const rec of done) this.ingest(rec, spans, callsByPod);
    this.sink.spans(spans);
    this.updateBreakers(t1, callsByPod);
    this.topology.rt.reconciliationPending = Math.max(0, this.topology.rt.reconciliationPending - CAL.payment.reconcilePerSec * dtSec);

    // ---- gauges at the end of the tick, from what is still in flight
    const snap = this.snapshot(t1, conds);
    for (const p of pods) {
      const mem = memResults.get(p);
      if (!mem || p.endMs !== undefined || p.phase === 'down' || p.phase === 'gone') continue;
      const pc = condOf.get(p);
      const w = win.get(p);
      const share = w && totalWin > 0 ? (w.b - w.a) / totalWin : 0;
      const cpuMs = ROUTES.reduce((s, r) => s + rates[r] * share * CAL.cpu.msPerRequest[r], 0);
      const cpuCores = Math.min(CAL.cpu.podCores, 0.03 + cpuMs / 1000 + mem.gcShare);
      this.lastSample.set(p.name, { cpuCores, rps: (byPod.get(p)?.length ?? 0) / dtSec });
      recordPodMetrics(p, { mem, cpuCores });
      const ps = snap.pods.get(p);
      for (const r of ROUTES) p.registry.upDown('http.server.active_requests', '{request}', { 'http.route': r === 'products' ? '/api/products' : r === 'availability' ? '/api/products/{id}/availability' : r === 'cart' ? '/api/cart' : '/api/checkout' }, 'Requests in flight').set(ps?.active[r] ?? 0);
      const cap = p.config.poolPerReplica;
      // A pool with waiting requests is by definition fully in use; the sampled count only differs by noise.
      const saturated = (ps?.poolPending ?? 0) > 0 || p.queues.pool > 1;
      const used = saturated ? cap : Math.min(cap, ps?.connUsed ?? 0);
      const open = Math.min(cap, Math.ceil(used * CAL.pool.idleFactor + CAL.pool.idleSlack));
      p.registry.upDown('db.client.connection.count', '{connection}', { 'db.client.connection.pool.name': 'main', 'db.client.connection.state': 'used' }, 'Pooled connections').set(used);
      p.registry.upDown('db.client.connection.count', '{connection}', { 'db.client.connection.pool.name': 'main', 'db.client.connection.state': 'idle' }, 'Pooled connections').set(Math.max(0, open - used));
      p.registry.upDown('db.client.connection.max', '{connection}', { 'db.client.connection.pool.name': 'main' }, 'Maximum pool size').set(cap);
      p.registry.upDown('db.client.connection.pending_requests', '{request}', { 'db.client.connection.pool.name': 'main' }, 'Requests waiting for a connection').set(ps?.poolPending ?? 0);
      if (p.config.paymentGuard === 'timeout+breaker') p.registry.gauge('shop.payment.circuit_breaker.state', '{state}', { 'server.address': PROVIDER_ADDRESS[this.state.paymentProvider] }, 'Circuit breaker state: 0 closed, 1 half-open, 2 open').set(p.breaker.state);
      void pc;
      this.sink.metrics(p.registry.collect(t1));
    }

    this.recordPostgres(t1, snap, conds);
    const available = this.topology.alive().filter((p) => p.phase === 'ready').length;
    this.sink.metrics(deploymentMetrics(this.topology.rt, available, t1, this.startMs));

    if (this.logs.length) {
      this.logs.sort((a, b) => a.timeMs - b.timeMs);
      this.sink.logs(this.logs);
      this.logs = [];
    }
  }

  // ---------------------------------------------------------- ingestion

  private ingest(rec: Rec, spans: SpanRecord[], callsByPod: Map<Pod, { calls: number; failures: number }>): void {
    const pod = rec.pod;
    const failed = rec.aborted || rec.status >= 500 || rec.status === 429;
    let trace: ReturnType<typeof buildTrace> | undefined;
    if (rec.traced) {
      trace = buildTrace(rec, pod.resource, this.traceIds, this.rngTrace);
      for (const s of trace.spans) spans.push(s);
      const lg = buildRequestLogs(rec, {
        resource: pod.resource,
        trace,
        rng: this.rngTrace,
        acquireTimeoutMs: CAL.pool.acquireTimeoutMs,
        sqlTimeoutSec: pod.config.sqlTimeoutSec,
        idempotency: pod.config.paymentIdempotency,
        guardTimeoutMs: CAL.payment.guardTimeoutMs,
        indexName: 'reservations_sku_status_idx',
      });
      for (const l of lg.app) this.logs.push(l);
      for (const l of lg.pg) this.logs.push(l);
    }
    if (rec.aborted) {
      recordAborted(pod.registry, rec);
    } else {
      recordPodRequest(pod.registry, rec, trace ? { traceId: trace.traceId, spanId: trace.rootSpanId } : undefined);
      recordPgRequest(this.pgRegistry, rec);
    }
    if (failed) this.stats.errors++;

    // Payment bookkeeping: breaker statistics and reconciliation.
    const pay = rec.payment;
    if (pay) {
      const c = callsByPod.get(pod) ?? { calls: 0, failures: 0 };
      c.calls++;
      if (pay.outcome === 'failed' || pay.outcome === 'timeout') c.failures++;
      callsByPod.set(pod, c);
    }
    const rt = this.topology.rt;
    if (rec.orphanCharge) rt.reconciliationPending += 1;
    const ambiguous = !!pay && (pay.outcome === 'timeout' || pay.outcome === 'unknown');

    // Client retries.
    let retried = false;
    if (failed && rec.retryable && rec.attempt < CAL.retries.maxAttempts && this.rngSample.chance(CAL.retries.retryProbability)) {
      const r = CAL.retries;
      const delay = pod.config.clientBackoff
        ? r.backoffBaseMs * Math.pow(2, rec.attempt - 1) * this.rngSample.range(0.5, 1.5)
        : this.rngSample.range(r.immediateDelayMs[0], r.immediateDelayMs[1]);
      this.retryQueue.push({ dueMs: rec.endMs + delay, route: rec.route, attempt: rec.attempt + 1, ambiguous: rec.route === 'checkout' && ambiguous });
      this.stats.retries++;
      retried = true;
    }
    if (ambiguous && !retried && this.rngSample.chance(CAL.payment.chargedDespiteTimeout)) rt.reconciliationPending += 1;
    if (rec.afterAmbiguous && rec.route === 'checkout' && !pod.config.paymentIdempotency && this.rngSample.chance(CAL.payment.chargedDespiteTimeout)) rt.reconciliationPending += 1;
  }

  private updateBreakers(t1: number, callsByPod: Map<Pod, { calls: number; failures: number }>): void {
    const b = CAL.payment.breaker;
    for (const pod of this.topology.pods) {
      if (pod.phase === 'gone' || pod.config.paymentGuard !== 'timeout+breaker') {
        pod.breaker.state = 0;
        continue;
      }
      const c = callsByPod.get(pod) ?? { calls: 0, failures: 0 };
      const address = PROVIDER_ADDRESS[this.state.paymentProvider];
      const log = (body: string, severity: LogRecord['severity']) => this.logs.push({ resource: pod.resource, timeMs: t1, severity, body, attrs: { 'server.address': address } });
      if (pod.breaker.state === 0) {
        if (c.calls >= b.minVolume && c.failures / c.calls >= b.failureRatio) {
          pod.breaker = { state: 2, openedAtMs: t1, calls: 0, failures: 0 };
          log(`circuit breaker opened for ${address} (${c.failures} of ${c.calls} calls failed)`, 'WARN');
        }
      } else if (pod.breaker.state === 2) {
        if (t1 - pod.breaker.openedAtMs >= b.openSec * 1000) {
          pod.breaker.state = 1;
          log(`circuit breaker half-open for ${address}, probing`, 'INFO');
        }
      } else if (c.calls > 0) {
        if (c.failures === 0) {
          pod.breaker = { state: 0, openedAtMs: 0, calls: 0, failures: 0 };
          log(`circuit breaker closed for ${address}`, 'INFO');
        } else {
          pod.breaker = { state: 2, openedAtMs: t1, calls: 0, failures: 0 };
          log(`circuit breaker re-opened for ${address} (probe failed)`, 'WARN');
        }
      }
    }
  }

  // ------------------------------------------------- end-of-tick snapshot

  private snapshot(t1: number, conds: Conditions) {
    const pods = new Map<Pod, { active: Record<RouteId, number>; connUsed: number; poolPending: number }>();
    let activeStmts = 0;
    let idleInTx = 0;
    let lockWaiting = 0;
    const lockByTable = new Map<string, number>();
    for (const rec of this.pending) {
      if (rec.startMs > t1 || rec.endMs <= t1) continue;
      let ps = pods.get(rec.pod);
      if (!ps) {
        ps = { active: { products: 0, availability: 0, cart: 0, checkout: 0 }, connUsed: 0, poolPending: 0 };
        pods.set(rec.pod, ps);
      }
      ps.active[rec.route]++;
      if (rec.poolWait && rec.poolWait[0] <= t1 && t1 < rec.poolWait[1]) ps.poolPending++;
      const held = rec.conn.some((iv) => iv[0] <= t1 && t1 < iv[1]);
      if (held) {
        ps.connUsed++;
        if (rec.idleTx && rec.idleTx[0] <= t1 && t1 < rec.idleTx[1]) idleInTx++;
        else if (phaseAt(rec, t1)) activeStmts++;
      }
      if (rec.lockWait && rec.lockWait[0] <= t1 && t1 < rec.lockWait[1]) {
        lockWaiting++;
        lockByTable.set('inventory', (lockByTable.get('inventory') ?? 0) + 1);
      }
    }
    void conds;
    return { pods, activeStmts, idleInTx, lockWaiting, lockByTable };
  }

  private recordPostgres(t1: number, snap: ReturnType<Engine['snapshot']>, conds: Conditions): void {
    const reg = this.pgRegistry;
    const infra = this.topology.rt.infra;
    let open = 0;
    for (const pod of this.topology.pods) {
      if (pod.phase === 'gone' || pod.phase === 'down' || pod.endMs !== undefined) continue;
      const ps = snap.pods.get(pod);
      const used = (ps?.poolPending ?? 0) > 0 || pod.queues.pool > 1 ? pod.config.poolPerReplica : Math.min(pod.config.poolPerReplica, ps?.connUsed ?? 0);
      open += Math.min(pod.config.poolPerReplica, Math.ceil(used * CAL.pool.idleFactor + CAL.pool.idleSlack));
    }
    const clientCap = Math.max(1, infra.postgresMaxConnections - CAL.pool.reservedConnections);
    const clients = Math.min(clientCap, open);
    const backends = clients + CAL.pool.reservedConnections;
    reg.upDown('postgresql.backends', '1', { 'db.namespace': DB_NAMESPACE }, 'Number of backends').set(backends);
    reg.gauge('postgresql.connection.max', '{connections}', {}, 'Configured maximum number of client connections').set(infra.postgresMaxConnections);
    const active = Math.min(clients, snap.activeStmts);
    const idleTx = Math.min(clients - active, snap.idleInTx);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'active' }, 'Backends by state').set(active);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'idle_in_transaction' }, 'Backends by state').set(idleTx);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'idle' }, 'Backends by state').set(Math.max(0, backends - active - idleTx));
    reg.gauge('postgresql.lock.waits', '{lock}', { 'postgresql.lock.mode': 'ShareLock', 'db.collection.name': 'inventory' }, 'Sessions waiting for a row lock').set(snap.lockWaiting);
    reg.gauge('system.cpu.utilization', '1', {}, 'CPU utilisation of the database host').set(Math.min(0.99, Math.max(0, conds.db.rho + 0.02 * (this.rngHeap.float() - 0.5))));
    this.sink.metrics(reg.collect(t1));
  }

  // ------------------------------------------------------------- status

  /** Conditions computed for the last tick, for tests and GET /state. */
  get conditions(): Conditions | null {
    return this.lastConditions;
  }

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
        requests: this.stats,
        inFlight: this.pending.length,
        reconciliationPending: Math.round(rt.reconciliationPending),
        db: { cpuUtilisation: Math.round(rt.db.cpuRho * 1000) / 1000, statementWaitMs: Math.round(rt.db.waitMs * 10) / 10 },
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
            poolQueue: Math.round(p.queues.pool),
            breaker: p.breaker.state,
          })),
      },
    };
  }
}
