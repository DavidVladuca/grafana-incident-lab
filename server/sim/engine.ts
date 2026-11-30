// The tick loop. One Engine is one run: its own seed, clock position, SystemState, Scenario and RuntimeState.
// The engine decides behaviour only from SystemState, Scenario and RuntimeState. It never reads design node IDs.
//
// Per tick: lifecycle events -> arrivals (new traffic + retries) -> memory/GC -> resource conditions ->
// simulateRequest() for every arrival -> flush finished requests into metrics, traces and logs -> gauges.

import { validateScenario, validateState, type Scenario, type SystemState } from '../../src/sim/contract.ts';
import { CAL, MIB } from './calibration.ts';
import { buildPgEventLogs, buildRequestLogs, POSTGRES_SOURCE } from './emit/logs.ts';
import { PGBOUNCER_SOURCE, recordPgBouncer, recordRedis, REDIS_SOURCE, pgbouncerLog, redisLog } from './emit/sidecars.ts';
import { deploymentMetrics, recordPodMetrics } from './emit/podMetrics.ts';
import { HTTP_BOUNDS, recordAborted, recordPgRequest, recordPodRequest, phaseAt, DB_NAMESPACE } from './emit/requestMetrics.ts';
import { MetricRegistry } from './emit/registry.ts';
import { buildTrace } from './emit/traces.ts';
import type { LogRecord, ResourceDesc, Sink, SpanRecord } from './emit/types.ts';
import { stepMemory } from './model/memory.ts';
import { cacheHit as cacheHitAt, expiryTimes, keyFill } from './model/cache.ts';
import { abortRec, failRecDbLost, rateLimitedRec, ROUTE_PATH, simulateRequest, type Rec } from './model/request.ts';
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
/** The ingress in front of shop-api. Same service, so its 503s count with the shop's requests; no container metrics, so it is not a pod on any panel. */
const EDGE_SOURCE: ResourceDesc = { service: 'shop-api', version: 'ingress', instance: 'ingress', extra: { 'k8s.namespace.name': 'wintergear', 'k8s.ingress.name': 'shop-api' } };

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
  private redisReg: MetricRegistry | null = null;
  private pgbReg: MetricRegistry | null = null;
  private cacheTick = { hits: 0, misses: 0 };
  private rngInfra: Rng;
  /** Requests that find no ready pod: the Kubernetes Service has no endpoints, so the ingress answers 503. */
  private rngEdge: Rng;
  private edgeReg: MetricRegistry;
  private nextPgbStats = 0;
  private seq = 0;
  private errorTraceBudget = CAL.sampling.errorTraceCapPerTick;
  private errorTraced = new Map<string, number>();
  private pgEventLogged = new Map<string, number>();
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
    const root = new Rng(this.seed);
    this.traffic = new Traffic(root.fork('traffic'));
    this.rngHeap = root.fork('heap');
    this.rngArrive = root.fork('arrivals');
    this.rngReq = root.fork('requests');
    this.rngSample = root.fork('sampling');
    this.rngTrace = root.fork('trace-shape');
    // Trace IDs also depend on the run ID, so two runs that reuse a seed (the smoke test does) never share a trace in Tempo.
    this.traceIds = new IdGen(root.fork(`trace-ids/${this.runId}`));
    this.pgRegistry = new MetricRegistry(POSTGRES_SOURCE, opts.startMs);
    this.rngInfra = root.fork('infra');
    this.rngEdge = root.fork('edge');
    this.edgeReg = new MetricRegistry(EDGE_SOURCE, opts.startMs);
    if (opts.state.cache === 'naive-5min') this.redisReg = new MetricRegistry(REDIS_SOURCE, opts.startMs - 3_600_000);
    if (opts.state.pgBouncer) this.pgbReg = new MetricRegistry(PGBOUNCER_SOURCE, opts.startMs - 3_600_000);
    this.nextPgbStats = opts.startMs + CAL.pgbouncer.statsLogSec * 1000;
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
    const attrs: Record<string, string> = { 'k8s.namespace.name': 'wintergear', 'k8s.event.reason': e.reason, 'k8s.event.type': e.type, 'k8s.object.kind': e.kind, 'k8s.object.name': e.name };
    if (e.kind === 'Pod') {
      const pod = this.topology.pods.find((p) => p.name === e.name);
      if (pod) attrs['k8s.pod.label.version'] = pod.spec.version;
    }
    this.logs.push({
      resource: EVENT_SOURCE,
      timeMs,
      severity: e.type === 'Warning' ? 'WARN' : 'INFO',
      body: e.message,
      attrs,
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

  /** Keep an error trace if the per-tick and per-type budgets allow. */
  private takeErrorTrace(type: string): boolean {
    if (this.errorTraceBudget <= 0) return false;
    const used = this.errorTraced.get(type) ?? 0;
    if (used >= CAL.sampling.errorTraceCapPerType) return false;
    this.errorTraced.set(type, used + 1);
    this.errorTraceBudget--;
    return true;
  }

  private maybeTraceAbort(rec: Rec): void {
    if (rec.traced) return;
    // Abandoned payment calls are what the restart evidence is about: they get their own budget.
    if (this.takeErrorTrace(rec.payment ? 'aborted_payment' : 'aborted')) rec.traced = true;
  }

  // ------------------------------------------------------------ control

  /** Apply a full new state. Returns the planned transitions. */
  applyState(next: SystemState, atMs = this.lastTickEnd): Transition[] {
    const v = validateState(next);
    if (!v.ok) throw new Error(`invalid state: ${v.errors.join('; ')}`);
    const prev = this.state;
    this.state = v.value;
    const transitions = this.topology.apply(prev, v.value, atMs);
    this.applyInfra(prev, v.value, atMs);
    this.transitionLog.push({ atMs, transitions });
    if (this.transitionLog.length > 20) this.transitionLog.shift();
    return transitions;
  }

  /** Infrastructure changes play out over time: an index build, a Postgres restart, a new cache or pooler. */
  private applyInfra(prev: SystemState, next: SystemState, now: number): void {
    const infra = this.topology.rt.infra;
    const tl = this.timeline;
    const topo = CAL.topology;

    // Index: building takes a minute or two and loads Postgres; dropping is instant.
    if (!prev.indexPresent && next.indexPresent && !infra.indexBuild && !infra.indexPresent) {
      const dur = this.rngInfra.range(topo.indexBuildSec[0], topo.indexBuildSec[1]) * 1000;
      infra.indexBuild = { startMs: now, endMs: now + dur };
      this.pgLog(now, 'INFO', 'LOG:  statement: CREATE INDEX CONCURRENTLY reservations_sku_status_idx ON reservations (sku, status)');
      tl.schedule(now + dur, () => {
        if (!infra.indexBuild || infra.indexBuild.endMs !== now + dur) return; // cancelled
        infra.indexBuild = null;
        infra.indexPresent = true;
        this.indexBuildGauge().set(1);
        this.pgLog(now + dur, 'INFO', `LOG:  duration: ${dur.toFixed(3)} ms  statement: CREATE INDEX CONCURRENTLY reservations_sku_status_idx ON reservations (sku, status)\nLOG:  CREATE INDEX CONCURRENTLY reservations_sku_status_idx completed`);
      });
    } else if (prev.indexPresent && !next.indexPresent) {
      infra.indexPresent = false;
      infra.indexBuild = null;
      this.pgLog(now, 'INFO', 'LOG:  statement: DROP INDEX reservations_sku_status_idx');
    }

    // Postgres restart (new max_connections or instance size): a short blip of connection errors, then new limits.
    if (prev.postgresMaxConnections !== next.postgresMaxConnections || prev.dbSize !== next.dbSize) {
      const from = now + 1000;
      const to = from + this.rngInfra.range(topo.pgBlipSec[0], topo.pgBlipSec[1]) * 1000;
      infra.pgDown = { fromMs: from, toMs: to };
      tl.schedule(from, () => {
        this.pgLog(from, 'WARN', 'LOG:  received fast shutdown request');
        this.pgLog(from + 300, 'INFO', 'LOG:  database system is shut down');
        for (const rec of this.pending) {
          if (rec.endMs > from && rec.conn.some((iv) => iv[0] < from && (iv[1] === 0 || iv[1] > from))) {
            failRecDbLost(rec, from);
            if (!rec.traced && this.takeErrorTrace('db_connection_lost')) rec.traced = true;
          }
        }
      });
      tl.schedule(to, () => {
        infra.pgDown = null;
        infra.postgresMaxConnections = this.state.postgresMaxConnections;
        infra.dbSize = this.state.dbSize;
        this.pgRegistry.reset(to);
        this.pgLog(to - 800, 'INFO', 'LOG:  database system was shut down at ' + new Date(from).toISOString());
        this.pgLog(to, 'INFO', `LOG:  database system is ready to accept connections (max_connections = ${infra.postgresMaxConnections})`);
      });
    }

    // PgBouncer and Redis: a new instance appears after a few seconds (a cache starts cold); removal is immediate.
    if (!prev.pgBouncer && next.pgBouncer) {
      const at = now + topo.sidecarStartSec * 1000;
      this.topologyEvent(now, 'pgbouncer-0', 'Created pod pgbouncer-0');
      tl.schedule(at, () => {
        if (!this.state.pgBouncer) return;
        infra.pgBouncer = true;
        infra.pgBouncerSinceMs = at;
        this.pgbReg = new MetricRegistry(PGBOUNCER_SOURCE, at);
        this.nextPgbStats = at + CAL.pgbouncer.statsLogSec * 1000;
        this.logs.push(pgbouncerLog(at, 'INFO', 'LOG  process up: PgBouncer 1.23.1, libevent 2.1.12-stable (epoll), adns: c-ares 1.27.0, tls: OpenSSL 3.3.2'));
        this.topologyEvent(at, 'pgbouncer-0', 'Container started');
      });
    } else if (prev.pgBouncer && !next.pgBouncer) {
      infra.pgBouncer = false;
      infra.pgBouncerSinceMs = null;
      this.pgbReg = null;
    }
    if (prev.cache === 'none' && next.cache === 'naive-5min') {
      const at = now + topo.sidecarStartSec * 1000;
      this.topologyEvent(now, 'redis-0', 'Created pod redis-0');
      tl.schedule(at, () => {
        if (this.state.cache !== 'naive-5min') return;
        infra.cache = 'naive-5min';
        infra.cacheSinceMs = at;
        this.redisReg = new MetricRegistry(REDIS_SOURCE, at);
        this.logs.push(redisLog(at, 'INFO', 'Ready to accept connections tcp'));
        this.topologyEvent(at, 'redis-0', 'Container started');
      });
    } else if (prev.cache !== 'none' && next.cache === 'none') {
      infra.cache = 'none';
      infra.cacheSinceMs = null;
      this.redisReg = null;
    }
  }

  private indexBuildGauge() {
    return this.pgRegistry.gauge('postgresql.index.build.progress', '1', { 'postgresql.index.name': 'reservations_sku_status_idx' }, 'Progress of CREATE INDEX CONCURRENTLY');
  }

  private pgLog(timeMs: number, severity: LogRecord['severity'], body: string): void {
    this.logs.push({ resource: POSTGRES_SOURCE, timeMs, severity, body, attrs: {} });
  }

  private topologyEvent(timeMs: number, pod: string, message: string): void {
    this.k8sEvent(timeMs, { type: 'Normal', reason: message.startsWith('Created') ? 'SuccessfulCreate' : 'Started', kind: 'Pod', name: pod, message });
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
      if (++n % flushEvery === 0) {
        await this.sink.flush();
        // Let the event loop breathe (control API, test runner) during long catch-ups such as backfill.
        await new Promise<void>((r) => setImmediate(r));
      }
    }
    if (n % flushEvery !== 0) await this.sink.flush();
  }

  private tick(t0: number, t1: number): void {
    const dtMs = t1 - t0;
    const dtSec = dtMs / 1000;
    this.errorTraceBudget = CAL.sampling.errorTraceCapPerTick;
    this.errorTraced.clear();
    this.pgEventLogged.clear();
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

    // Time in this tick when at least one pod could take traffic; the rest of the tick has no endpoint.
    let coveredMs = 0;
    let open: { a: number; b: number } | null = null;
    for (const w of [...win.values()].sort((x, y) => x.a - y.a)) {
      if (open && w.a <= open.b) open.b = Math.max(open.b, w.b);
      else {
        if (open) coveredMs += open.b - open.a;
        open = { ...w };
      }
    }
    if (open) coveredMs += open.b - open.a;
    const edge: { route: RouteId; atMs: number; attempt: number }[] = [];

    // ---- arrivals: new traffic, then retries that fall due
    const rates = this.traffic.rates((t0 - this.startMs) / 1000, this.scenario);
    this.lastRates = { total: ROUTES.reduce((s, r) => s + rates[r], 0) };
    const arrivals: Arrival[] = [];
    this.retryQueue.sort((x, y) => x.dueMs - y.dueMs);
    const due: Retry[] = [];
    while (this.retryQueue.length && this.retryQueue[0]!.dueMs < t1) due.push(this.retryQueue.shift()!);
    const uncoveredSec = Math.max(0, dtMs - coveredMs) / 1000;
    if (uncoveredSec > 1e-6) {
      for (const route of ROUTES) {
        const n = this.rngEdge.poisson(rates[route] * uncoveredSec);
        for (let i = 0; i < n; i++) edge.push({ route, atMs: this.rngEdge.range(t0, t1), attempt: 1 });
      }
    }
    if (!serving.length) for (const r of due) edge.push({ route: r.route, atMs: Math.max(t0, r.dueMs), attempt: r.attempt });
    if (serving.length) {
      for (const route of ROUTES) {
        const n = this.rngArrive.poisson(rates[route] * (coveredMs / 1000));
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
    // ---- checkout rate limit: excess requests get a 429 and never reach the pool
    const limited: Arrival[] = [];
    const nServing = Math.max(1, serving.filter((p) => p.endMs === undefined).length);
    for (const p of serving) {
      const lim = p.config.admissionRps;
      const mine = byPod.get(p);
      if (lim === null || !mine || p.endMs !== undefined) {
        p.admission = { tokens: 1e9, lastMs: t0 };
        continue;
      }
      const perPod = lim / nServing;
      const burst = Math.max(1, perPod * CAL.admission.burstSec);
      const co = mine.filter((a) => a.route === 'checkout').sort((x, y) => x.startMs - y.startMs);
      let tokens = Math.min(burst, p.admission.tokens);
      let last = Math.max(p.admission.lastMs, t0 - 1000);
      const reject = new Set<Arrival>();
      for (const a of co) {
        tokens = Math.min(burst, tokens + ((a.startMs - last) / 1000) * perPod);
        last = a.startMs;
        if (tokens >= 1) tokens -= 1;
        else reject.add(a);
      }
      p.admission = { tokens, lastMs: last };
      if (reject.size) {
        byPod.set(p, mine.filter((a) => !reject.has(a)));
        for (const a of reject) limited.push(a);
      }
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
      if (!others.length) {
        edge.push({ route: a.route, atMs: a.startMs, attempt: a.attempt });
        continue;
      }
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
    const infra = this.topology.rt.infra;
    const cacheHit = infra.cache === 'naive-5min' && infra.cacheSinceMs !== null ? cacheHitAt({ sinceMs: infra.cacheSinceMs }, (t0 + t1) / 2) : 0;
    const build = infra.indexBuild;
    const extraDbCores = build && t0 < build.endMs ? CAL.db.indexBuildCores : 0;
    const pgDownWindow: [number, number] | null = infra.pgDown ? [infra.pgDown.fromMs, infra.pgDown.toMs] : null;
    const conds = solve({ pods: podInputs, rt: this.topology.rt, scenario: this.scenario, provider: this.state.paymentProvider, cacheHit, extraDbCores, pgDown: pgDownWindow, dtSec });
    this.lastConditions = conds;
    const condOf = new Map<Pod, PodCond>(conds.pods.map((c) => [c.pod, c]));

    // ---- simulate every arrival (rate-limited ones first: they are cheap 429s)
    for (const a of limited) {
      const pc = condOf.get(a.pod);
      if (!pc) continue;
      const rec = rateLimitedRec(pc, a.route, a.startMs, a.attempt, a.afterAmbiguous, this.rngReq, this.seq++);
      this.stats.requests++;
      rec.traced = this.rngSample.float() < CAL.sampling.traceHead;
      if (!rec.traced && this.takeErrorTrace('429')) rec.traced = true;
      this.pending.push(rec);
    }
    const limitedSet = new Set(limited);
    for (const a of arrivals) {
      if (limitedSet.has(a)) continue;
      const pc = condOf.get(a.pod);
      if (!pc) continue;
      const rec = simulateRequest(conds, pc, a.route, a.startMs, a.attempt, a.afterAmbiguous, this.rngReq, this.seq++);
      this.stats.requests++;
      rec.traced = this.rngSample.float() < CAL.sampling.traceHead;
      if (a.pod.endMs !== undefined && rec.endMs > a.pod.endMs && a.pod.endMs >= rec.startMs) abortRec(rec, a.pod.endMs);
      if (rec.aborted) this.maybeTraceAbort(rec);
      else if (!rec.traced && rec.status >= 500 && this.takeErrorTrace(rec.errorType ?? String(rec.status))) rec.traced = true;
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
      const worst = mem.majorGcSec.length ? Math.max(...mem.majorGcSec) * 1000 : 0;
      if (worst >= CAL.sampling.gcPressureLogMs) {
        this.logs.push({ resource: p.resource, timeMs: t1 - 1000, severity: 'WARN', body: `GC pressure: major collection took ${Math.round(worst)}ms (heap used ${Math.round(p.heap.usedBytes / MIB)}MiB of ${Math.round(p.heap.limitBytes / MIB)}MiB limit)`, attrs: { 'process.runtime.gc.pause_ms': Math.round(worst) } });
      }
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

    this.recordEdge(edge, t1);
    this.recordPostgres(t1, snap, conds);
    this.recordSidecars(t0, t1, snap, conds, pods);
    const available = this.topology.alive().filter((p) => p.phase === 'ready').length;
    // A process that is told to stop flushes its metrics one last time (a crash does not).
    for (const p of pods) {
      if (p.phase === 'gone' && p.endMs !== undefined && p.endMs > t0 && p.endMs <= t1 && p.lastOom?.atMs !== p.endMs) this.sink.metrics(p.registry.collect(p.endMs));
    }
    this.sink.metrics(deploymentMetrics(this.topology.rt, available, t1, this.startMs));

    if (this.logs.length) {
      this.logs.sort((a, b) => a.timeMs - b.timeMs);
      this.sink.logs(this.logs);
      this.logs = [];
    }
  }

  /** 503s from the ingress while no pod is ready: counted with the shop's requests, retried by clients like any failure. */
  private recordEdge(edge: { route: RouteId; atMs: number; attempt: number }[], t1: number): void {
    if (edge.length) {
      const r = CAL.retries;
      for (const e of edge) {
        const { method, route } = ROUTE_PATH[e.route];
        const durS = this.rngEdge.range(0.0005, 0.003);
        this.edgeReg
          .histogram('http.server.request.duration', 's', HTTP_BOUNDS, { 'http.request.method': method, 'http.route': route, 'http.response.status_code': 503, 'error.type': 'no_ready_pod' }, 'Duration of HTTP server requests')
          .record(durS);
        this.stats.requests++;
        if (e.attempt < r.maxAttempts && this.rngEdge.chance(this.state.clientBackoff ? r.backoffRetryProbability : r.retryProbability)) {
          const delay = this.state.clientBackoff ? r.backoffBaseMs * Math.pow(2, e.attempt - 1) * this.rngEdge.range(0.5, 1.5) : this.rngEdge.range(r.immediateDelayMs[0], r.immediateDelayMs[1]);
          this.retryQueue.push({ dueMs: e.atMs + durS * 1000 + delay, route: e.route, attempt: e.attempt + 1, ambiguous: false });
          this.stats.retries++;
        }
      }
      this.logs.push({
        resource: EDGE_SOURCE,
        timeMs: t1,
        severity: 'ERROR',
        body: `no ready endpoints for service wintergear/shop-api: answered ${edge.length} request(s) with 503 in the last ${CAL.tickSec} s`,
        attrs: { 'http.response.status_code': 503, 'error.type': 'no_ready_pod' },
      });
    }
    this.sink.metrics(this.edgeReg.collect(t1));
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
    if (!rec.traced) {
      // Postgres logs these server-side events for every request, not only sampled ones (capped per tick).
      for (const e of buildPgEventLogs(rec)) {
        const n = this.pgEventLogged.get(e.kind) ?? 0;
        if (n < CAL.sampling.pgEventLogCapPerTick) {
          this.pgEventLogged.set(e.kind, n + 1);
          this.logs.push(e.log);
        }
      }
    }
    if (rec.aborted) {
      recordAborted(pod.registry, rec);
    } else {
      recordPodRequest(pod.registry, rec, trace ? { traceId: trace.traceId, spanId: trace.rootSpanId } : undefined);
      recordPgRequest(this.pgRegistry, rec);
    }
    if (failed) this.stats.errors++;
    if (rec.cache === 'hit') this.cacheTick.hits++;
    else if (rec.cache === 'miss') this.cacheTick.misses++;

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
    const retryP = pod.config.clientBackoff ? CAL.retries.backoffRetryProbability : CAL.retries.retryProbability;
    if (failed && rec.retryable && rec.attempt < CAL.retries.maxAttempts && this.rngSample.chance(retryP)) {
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
    // Postgres is down: it emits nothing until it is back.
    if (infra.pgDown && t1 > infra.pgDown.fromMs && t1 <= infra.pgDown.toMs) return;
    let open = 0;
    if (infra.pgBouncer) {
      // Server connections belong to PgBouncer, not to the app pools.
      open = Math.min(conds.pb.servers, Math.ceil(conds.pb.busy * CAL.pool.idleFactor + 2));
    } else {
      for (const pod of this.topology.pods) {
        if (pod.phase === 'gone' || pod.phase === 'down' || pod.endMs !== undefined) continue;
        const ps = snap.pods.get(pod);
        const used = (ps?.poolPending ?? 0) > 0 || pod.queues.pool > 1 ? pod.config.poolPerReplica : Math.min(pod.config.poolPerReplica, ps?.connUsed ?? 0);
        open += Math.min(pod.config.poolPerReplica, Math.ceil(used * CAL.pool.idleFactor + CAL.pool.idleSlack));
      }
    }
    if (infra.indexBuild) {
      const b = infra.indexBuild;
      this.indexBuildGauge().set(Math.min(1, Math.max(0, (t1 - b.startMs) / (b.endMs - b.startMs))));
    }
    const clientCap = Math.max(1, infra.postgresMaxConnections - CAL.pool.reservedConnections);
    const clients = Math.min(clientCap, open);
    const backends = clients + CAL.pool.reservedConnections;
    reg.upDown('postgresql.backends', '1', { 'db.namespace': DB_NAMESPACE }, 'Number of backends').set(backends);
    reg.gauge('postgresql.connection.max', '{connections}', {}, 'Configured maximum number of client connections').set(infra.postgresMaxConnections);
    const idleTx = Math.min(clients, snap.idleInTx);
    const active = Math.min(clients - idleTx, snap.activeStmts);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'active' }, 'Backends by state').set(active);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'idle_in_transaction' }, 'Backends by state').set(idleTx);
    reg.gauge('postgresql.activity.count', '{connection}', { 'postgresql.state': 'idle' }, 'Backends by state').set(Math.max(0, backends - active - idleTx));
    reg.gauge('postgresql.lock.waits', '{lock}', { 'postgresql.lock.mode': 'ShareLock', 'db.collection.name': 'inventory' }, 'Sessions waiting for a row lock').set(snap.lockWaiting);
    reg.gauge('system.cpu.utilization', '1', {}, 'CPU utilisation of the database host').set(Math.min(0.99, Math.max(0, conds.db.rho + 0.02 * (this.rngHeap.float() - 0.5))));
    this.sink.metrics(reg.collect(t1));
  }

  private recordSidecars(t0: number, t1: number, snap: ReturnType<Engine['snapshot']>, conds: Conditions, pods: Pod[]): void {
    const infra = this.topology.rt.infra;
    const dtSec = (t1 - t0) / 1000;
    const podsUp = pods.filter((p) => p.phase !== 'gone' && p.phase !== 'down' && p.endMs === undefined).length;
    if (this.redisReg && infra.cache === 'naive-5min' && infra.cacheSinceMs !== null) {
      const since = { sinceMs: infra.cacheSinceMs };
      const bursts = expiryTimes(infra.cacheSinceMs, t0, t1).length;
      if (bursts > 0) {
        const keys = CAL.cache.keys;
        this.logs.push(redisLog(expiryTimes(infra.cacheSinceMs, t0, t1)[0]!, 'INFO', `${keys} keys expired in the active expire cycle (db0): all keys shared one TTL`));
      }
      recordRedis(this.redisReg, { hits: this.cacheTick.hits, misses: this.cacheTick.misses, fill: keyFill(since, t1), expired: bursts * CAL.cache.keys, clients: podsUp * 2 + 1, dtSec });
      this.sink.metrics(this.redisReg.collect(t1));
    }
    this.cacheTick = { hits: 0, misses: 0 };
    if (this.pgbReg && infra.pgBouncer) {
      const busy = Math.round(conds.pb.busy);
      let open = 0;
      for (const [pod, ps] of snap.pods) open += Math.min(pod.config.poolPerReplica, Math.ceil(ps.connUsed * CAL.pool.idleFactor + CAL.pool.idleSlack));
      const waiting = Math.round(this.topology.rt.pb.queue);
      const serversOpen = Math.min(conds.pb.servers, Math.ceil(conds.pb.busy * CAL.pool.idleFactor + 2));
      recordPgBouncer(this.pgbReg, { clientsActive: Math.min(busy + waiting, open), clientsWaiting: waiting, clientsIdle: Math.max(0, open - busy - waiting), serversActive: Math.min(busy, conds.pb.servers), serversIdle: Math.max(0, serversOpen - busy) });
      this.sink.metrics(this.pgbReg.collect(t1));
      if (conds.pb.abandon > 0.01) {
        const n = Math.min(5, Math.ceil(conds.pb.abandon * 20));
        for (let i = 0; i < n; i++) this.logs.push(pgbouncerLog(t0 + this.rngInfra.float() * (t1 - t0), 'WARN', `LOG  C-0x${(0x55d0c0a0 + this.rngInfra.int(0, 0xffff)).toString(16)}: shop/app@10.0.4.${this.rngInfra.int(10, 250)}:${this.rngInfra.int(30000, 60000)} closing because: query_wait_timeout (age=${Math.round(conds.pb.maxWaitMs / 1000)}s)`));
      }
      if (t1 >= this.nextPgbStats) {
        this.nextPgbStats += CAL.pgbouncer.statsLogSec * 1000;
        const x = Math.round(conds.pb.lambda);
        this.logs.push(pgbouncerLog(t1, 'INFO', `LOG  stats: ${x} xacts/s, ${Math.round(x * 3)} queries/s, in ${Math.round(x * 0.4)} B/s, out ${Math.round(x * 5.1)} B/s, xact ${Math.round(conds.db.detMs * 1000 + 900)} us, query ${Math.round(conds.db.detMs * 1000 + 400)} us, wait ${Math.round((conds.pb.detMs + conds.pb.stochMs) * 1000)} us`));
      }
    }
  }

  // ------------------------------------------------------------- status

  /** Conditions computed for the last tick, for tests and GET /state. */
  get conditions(): Conditions | null {
    return this.lastConditions;
  }

  status() {
    const rt = this.topology.rt;
    // The latest applied state has finished playing out once its longest planned transition is over.
    const last = this.transitionLog.at(-1);
    const settleMs = last ? last.atMs + Math.max(0, ...last.transitions.map((t) => t.durationSec)) * 1000 : 0;
    return {
      runId: this.runId,
      seed: this.seed,
      time: new Date(this.lastTickEnd).toISOString(),
      state: this.state,
      scenario: this.scenario,
      transitions: last?.transitions ?? [],
      /** True once the transitions of the last applied state are over. */
      settled: this.lastTickEnd >= settleMs,
      settledAt: last && last.transitions.length ? new Date(settleMs).toISOString() : null,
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
