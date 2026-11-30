// Stage K audit (docs/plans/step-5-all-paths.md): runs every design situation and every action on a virtual clock and
// records what the player could read in Grafana, every 30 seconds. Nothing here judges; the report does that.
//
//   node server/sim/audit.ts [--seeds 42,7] [--only n-A,n-AA] [--recurrence-min 120] [--jobs 7] [--out raw.json] [--summary summary.json]
//   node server/sim/audit.ts --summarize raw.json [--summary summary.json]
//
// --out keeps every 30 s reading (about 10 MB); --summary keeps window means (docs/audit/stage-k-measurements.json).
//
// --jobs runs one child process per situation, that many at a time, and merges their output.
//
// A situation runs its node's state under its incident's scenario (Incident 3: one minute of baseline first, as in the
// evidence tests). An action runs the situation for four minutes of trouble, applies the target node's state, and keeps
// going for AFTER_MIN minutes. Actions at Incident 3 then run the design's recurrence (both providers degraded).
// Like the design's stageStart rule, every situation starts from fresh processes: nothing carries over from earlier.

import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { presetScenario, type PresetName, type SystemState } from '../../src/sim/contract.ts';
import { Engine } from './engine.ts';
import type { HistogramData, LogRecord, MetricPoint, Sink } from './emit/types.ts';

const SAMPLE_SEC = 30;
const SITUATION_MIN = 10;
const BEFORE_ACTION_MIN = 4;
const AFTER_MIN = 20;
const INCIDENT3_AT_MIN = 1;
const T0 = Date.UTC(2026, 10, 23, 12, 0, 0);
const PRESET_BY_STAGE: PresetName[] = ['incident-1', 'incident-2', 'incident-3'];

interface DesignNode {
  stage: number;
  symptoms: string;
  evidence: string;
  choices: { title: string; immediate: string; later: string; target: string }[];
}

// ------------------------------------------------------------------ a sink that keeps only what a reading needs

const KEEP = new Set([
  'http.server.request.duration',
  'http.client.request.duration',
  'db.client.connection.wait_time',
  'db.client.connection.timeouts',
  'db.client.connection.pending_requests',
  'db.client.connection.count',
  'db.client.connection.max',
  'postgresql.connection.rejected',
  'postgresql.backends',
  'postgresql.connection.max',
  'postgresql.activity.count',
  'postgresql.lock.waits',
  'postgresql.sequential_scans',
  'postgresql.statement.timeouts',
  'system.cpu.utilization',
  'redis.keyspace.hits',
  'redis.keyspace.misses',
  'shop.payment.attempts',
  'shop.payment.circuit_breaker.state',
  'shop.payment.reconciliation.pending',
  'shop.orders.placed',
  'container.memory.working_set',
  'k8s.container.memory_limit',
  'k8s.deployment.available',
]);

const keyOf = (p: MetricPoint) => `${p.name}|${p.resource.instance}|${JSON.stringify(p.attrs)}|${p.startMs}`;

class AuditSink implements Sink {
  latest = new Map<string, MetricPoint>();
  logBuf: LogRecord[] = [];

  metrics(points: MetricPoint[]): void {
    for (const p of points) if (KEEP.has(p.name)) this.latest.set(keyOf(p), p);
  }
  spans(): void {}
  logs(logs: LogRecord[]): void {
    for (const l of logs) if (l.severity === 'WARN' || l.severity === 'ERROR' || l.resource.service === 'k8s-events') this.logBuf.push(l);
  }
  async flush(): Promise<void> {}
}

// ------------------------------------------------------------------ readings

type Num = number | null;

export interface Reading {
  /** Minutes from the action (or from the start of a situation). */
  t: number;
  rps: number;
  /** Shares of all requests. */
  serverErrors: number;
  rejected429: number;
  checkout: { rps: number; failed: number; serverErrors: number; rejected429: number; p50: Num; p95: Num; byError: Record<string, number> };
  ordersPerSec: number;
  productsP95: Num;
  availabilityP95: Num;
  pool: { waiting: number; waitMeanSec: Num; timeoutsPerSec: number; used: number; max: number };
  db: { rejectedPerSec: number; backends: number; maxConnections: Num; idleInTx: number; lockWaits: number; seqScansPerSec: number; statementTimeoutsPerSec: number; cpu: Num };
  cacheHit: Num;
  payment: { perSec: Record<string, number>; p95: Num };
  breakerOpen: Num;
  reconciliationPending: Num;
  /** Highest working set as a share of its memory limit, over the pods alive now. */
  memoryShare: Num;
  podsAvailable: Num;
  events: Record<string, number>;
  /** WARN and ERROR log lines in the window, by their first words. */
  logs: Record<string, number>;
}

type Snapshot = Map<string, MetricPoint>;

function delta(now: Snapshot, prev: Snapshot, name: string, match: (p: MetricPoint) => boolean = () => true): number {
  let total = 0;
  for (const [k, p] of now) {
    if (p.name !== name || !match(p) || p.value === undefined) continue;
    total += p.value - (prev.get(k)?.value ?? 0);
  }
  return total;
}

function histDelta(now: Snapshot, prev: Snapshot, name: string, match: (p: MetricPoint) => boolean = () => true): HistogramData {
  const out: HistogramData = { bounds: [], counts: [], sum: 0, count: 0 };
  for (const [k, p] of now) {
    if (p.name !== name || !match(p) || !p.hist) continue;
    const b = prev.get(k)?.hist;
    if (!out.bounds.length) {
      out.bounds = p.hist.bounds;
      out.counts = new Array(p.hist.counts.length).fill(0);
    }
    out.count += p.hist.count - (b?.count ?? 0);
    out.sum += p.hist.sum - (b?.sum ?? 0);
    p.hist.counts.forEach((c, i) => (out.counts[i]! += c - (b?.counts[i] ?? 0)));
  }
  return out;
}

/** Like histogram_quantile: linear inside the bucket. */
function quantile(h: HistogramData, q: number): Num {
  if (h.count <= 0) return null;
  const target = q * h.count;
  let acc = 0;
  for (let i = 0; i < h.counts.length; i++) {
    const c = h.counts[i]!;
    if (acc + c >= target) {
      const lo = i === 0 ? 0 : h.bounds[i - 1]!;
      const hi = i < h.bounds.length ? h.bounds[i]! : lo;
      return c > 0 ? lo + ((hi - lo) * (target - acc)) / c : hi;
    }
    acc += c;
  }
  return null;
}

/** Gauges of series that reported in the last tick or two. */
function gauges(now: Snapshot, atMs: number, name: string, match: (p: MetricPoint) => boolean = () => true): MetricPoint[] {
  return [...now.values()].filter((p) => p.name === name && p.timeMs >= atMs - 12_000 && match(p) && p.value !== undefined);
}
const sumOf = (ps: MetricPoint[]) => ps.reduce((s, p) => s + p.value!, 0);
const maxOf = (ps: MetricPoint[]): Num => (ps.length ? Math.max(...ps.map((p) => p.value!)) : null);
const share = (a: number, b: number) => (b > 0 ? a / b : 0);

function logKey(l: LogRecord): string {
  if (l.resource.service === 'k8s-events') return '';
  const body = l.body.split('\n')[0]!.replace(/\d+(\.\d+)?/g, 'N').replace(/'[^']*'/g, "'…'");
  return `${l.resource.service} ${l.severity}: ${body.slice(0, 70)}`;
}

function reading(t: number, now: Snapshot, prev: Snapshot, logs: LogRecord[], atMs: number): Reading {
  const sec = SAMPLE_SEC;
  const isApi = (p: MetricPoint) => p.resource.service === 'shop-api';
  const http = (extra: (p: MetricPoint) => boolean) => histDelta(now, prev, 'http.server.request.duration', (p) => isApi(p) && extra(p));
  const status = (p: MetricPoint) => Number(p.attrs['http.response.status_code']);
  const route = (r: string) => (p: MetricPoint) => p.attrs['http.route'] === r;
  const all = http(() => true).count;
  const co = (extra: (p: MetricPoint) => boolean = () => true) => http((p) => route('/api/checkout')(p) && extra(p));
  const coAll = co();

  const byError: Record<string, number> = {};
  for (const [k, p] of now) {
    if (p.name !== 'http.server.request.duration' || !route('/api/checkout')(p) || !p.hist || status(p) < 400) continue;
    const label = String(p.attrs['error.type'] ?? status(p));
    byError[label] = (byError[label] ?? 0) + p.hist.count - (prev.get(k)?.hist?.count ?? 0);
  }
  for (const k of Object.keys(byError)) {
    byError[k] = share(byError[k]!, coAll.count);
    if (byError[k] === 0) delete byError[k];
  }

  const perSec: Record<string, number> = {};
  for (const [k, p] of now) {
    if (p.name !== 'shop.payment.attempts') continue;
    const label = `${p.attrs.outcome}@${p.attrs['server.address']}`;
    perSec[label] = (perSec[label] ?? 0) + (p.value! - (prev.get(k)?.value ?? 0)) / sec;
  }
  for (const k of Object.keys(perSec)) if (perSec[k] === 0) delete perSec[k];

  const hits = delta(now, prev, 'redis.keyspace.hits');
  const misses = delta(now, prev, 'redis.keyspace.misses');
  const wait = histDelta(now, prev, 'db.client.connection.wait_time');
  const working = gauges(now, atMs, 'container.memory.working_set');
  const memShares = working.flatMap((w) => {
    const lim = gauges(now, atMs, 'k8s.container.memory_limit', (p) => p.resource.instance === w.resource.instance)[0];
    return lim ? [w.value! / lim.value!] : [];
  });

  const events: Record<string, number> = {};
  const logCount: Record<string, number> = {};
  for (const l of logs) {
    if (l.resource.service === 'k8s-events') {
      const r = String(l.attrs['k8s.event.reason']);
      events[r] = (events[r] ?? 0) + 1;
    } else {
      const k = logKey(l);
      logCount[k] = (logCount[k] ?? 0) + 1;
    }
  }

  return {
    t,
    rps: all / sec,
    serverErrors: share(http((p) => status(p) >= 500).count, all),
    rejected429: share(http((p) => status(p) === 429).count, all),
    checkout: {
      rps: coAll.count / sec,
      failed: share(co((p) => status(p) >= 400).count, coAll.count),
      serverErrors: share(co((p) => status(p) >= 500).count, coAll.count),
      rejected429: share(co((p) => status(p) === 429).count, coAll.count),
      p50: quantile(coAll, 0.5),
      p95: quantile(coAll, 0.95),
      byError,
    },
    ordersPerSec: delta(now, prev, 'shop.orders.placed') / sec,
    productsP95: quantile(http(route('/api/products')), 0.95),
    availabilityP95: quantile(http(route('/api/products/{id}/availability')), 0.95),
    pool: {
      waiting: sumOf(gauges(now, atMs, 'db.client.connection.pending_requests')),
      waitMeanSec: wait.count ? wait.sum / wait.count : null,
      timeoutsPerSec: delta(now, prev, 'db.client.connection.timeouts') / sec,
      used: sumOf(gauges(now, atMs, 'db.client.connection.count', (p) => p.attrs['db.client.connection.state'] === 'used')),
      max: sumOf(gauges(now, atMs, 'db.client.connection.max')),
    },
    db: {
      rejectedPerSec: delta(now, prev, 'postgresql.connection.rejected') / sec,
      backends: sumOf(gauges(now, atMs, 'postgresql.backends')),
      maxConnections: maxOf(gauges(now, atMs, 'postgresql.connection.max')),
      idleInTx: sumOf(gauges(now, atMs, 'postgresql.activity.count', (p) => p.attrs['postgresql.state'] === 'idle_in_transaction')),
      lockWaits: sumOf(gauges(now, atMs, 'postgresql.lock.waits')),
      seqScansPerSec: delta(now, prev, 'postgresql.sequential_scans', (p) => p.attrs['db.collection.name'] === 'reservations') / sec,
      statementTimeoutsPerSec: delta(now, prev, 'postgresql.statement.timeouts') / sec,
      cpu: maxOf(gauges(now, atMs, 'system.cpu.utilization')),
    },
    cacheHit: hits + misses > 0 ? hits / (hits + misses) : null,
    payment: { perSec, p95: quantile(histDelta(now, prev, 'http.client.request.duration'), 0.95) },
    breakerOpen: maxOf(gauges(now, atMs, 'shop.payment.circuit_breaker.state')),
    reconciliationPending: maxOf(gauges(now, atMs, 'shop.payment.reconciliation.pending')),
    memoryShare: memShares.length ? Math.max(...memShares) : null,
    podsAvailable: maxOf(gauges(now, atMs, 'k8s.deployment.available')),
    events,
    logs: logCount,
  };
}

// ------------------------------------------------------------------ runs

class Run {
  sink = new AuditSink();
  engine: Engine;
  private prev: Snapshot = new Map();
  /** Readings are timed from here. */
  zeroMs = T0;

  constructor(seed: number, state: SystemState, preset: PresetName) {
    this.engine = new Engine({ seed, runId: `audit-${seed}`, state, scenario: presetScenario(preset)!, startMs: T0, sink: this.sink });
  }

  /** Advance by whole samples, returning one reading per sample. */
  async advance(minutes: number, record = true): Promise<Reading[]> {
    const out: Reading[] = [];
    const steps = Math.round((minutes * 60) / SAMPLE_SEC);
    for (let i = 0; i < steps; i++) {
      await this.engine.advanceTo(this.engine.lastTickEnd + SAMPLE_SEC * 1000, 6);
      const now = new Map(this.sink.latest);
      const at = this.engine.lastTickEnd;
      if (record) out.push(round(reading((at - this.zeroMs) / 60_000, now, this.prev, this.sink.logBuf, at)));
      this.sink.logBuf = [];
      // Series of processes that ended stay out of the next delta: keep only those that reported recently.
      for (const [k, p] of this.sink.latest) if (p.timeMs < at - 120_000) this.sink.latest.delete(k);
      this.prev = now;
    }
    return out;
  }
}

function round<T>(x: T): T {
  return JSON.parse(JSON.stringify(x, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(3)) : v)));
}

async function situation(node: DesignNode, state: SystemState, seed: number): Promise<Reading[]> {
  if (node.stage < 2) return new Run(seed, state, PRESET_BY_STAGE[node.stage]!).advance(SITUATION_MIN);
  const run = new Run(seed, state, 'baseline');
  run.zeroMs = T0 + INCIDENT3_AT_MIN * 60_000;
  const before = await run.advance(INCIDENT3_AT_MIN);
  run.engine.applyScenario(presetScenario('incident-3')!);
  return [...before, ...(await run.advance(SITUATION_MIN - INCIDENT3_AT_MIN))];
}

interface ActionResult {
  /** Readings from two minutes before the action to AFTER_MIN after it. */
  after: Reading[];
  /** Incident 3 only: the design's recurrence, both providers degraded, one reading every 10 minutes. */
  recurrence?: Reading[];
}

async function action(node: DesignNode, from: SystemState, to: SystemState, seed: number, recurrenceMin: number): Promise<ActionResult> {
  // recurrenceMin is 0 for every seed but the first: one recurrence per action is enough and it is the slow part.
  const stage = node.stage;
  const run = new Run(seed, from, stage < 2 ? PRESET_BY_STAGE[stage]! : 'baseline');
  const lead = stage < 2 ? 0 : INCIDENT3_AT_MIN;
  if (lead) {
    await run.advance(lead, false);
    run.engine.applyScenario(presetScenario('incident-3')!);
  }
  await run.advance(BEFORE_ACTION_MIN - 2, false);
  run.zeroMs = run.engine.lastTickEnd + 2 * 60_000;
  const before = await run.advance(2);
  run.engine.applyState(to);
  const after = [...before, ...(await run.advance(AFTER_MIN))];
  if (stage < 2 || recurrenceMin <= 0) return { after };
  run.engine.applyScenario(presetScenario('recurrence')!);
  const recurrence: Reading[] = [];
  for (let m = 0; m < recurrenceMin; m += 10) {
    await run.advance(9.5, false);
    recurrence.push(...(await run.advance(0.5)));
  }
  return { after, recurrence };
}

// ------------------------------------------------------------------ main

// ------------------------------------------------------------------ summary: window means, for the report and Stage L

const SITUATION_WINDOWS: [string, number, number][] = [['0-3', 0, 3], ['4-7', 4, 7], ['8-10', 8, 10]];
const ACTION_WINDOWS: [string, number, number][] = [['before', -2, 0], ['0-2', 0, 2], ['2-4', 2, 4], ['4-7', 4, 7], ['8-10', 8, 10], ['10-20', 10, 20]];

/** Mean of each number over the readings (nulls skipped, missing record keys count as 0); events and logs are summed. */
function combine(values: unknown[], sum: boolean): unknown {
  const present = values.filter((v) => v !== null && v !== undefined);
  if (!present.length) return null;
  if (typeof present[0] === 'number') {
    const xs = present.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (!xs.length) return null;
    const total = xs.reduce((s, x) => s + x, 0);
    return Number((sum ? total : total / xs.length).toPrecision(4));
  }
  const keys = [...new Set(present.flatMap((v) => Object.keys(v as object)))];
  return Object.fromEntries(keys.map((k) => [k, combine(present.map((v) => (v as Record<string, unknown>)[k] ?? 0), sum || k === 'events' || k === 'logs')]));
}

export function summarizeWindow(rs: Reading[]): Record<string, unknown> | null {
  if (!rs.length) return null;
  const { t: _t, logs, ...mean } = combine(rs, false) as Record<string, unknown>;
  const topLogs = Object.entries((logs ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const fin = (xs: Num[]) => xs.filter((x): x is number => x !== null && Number.isFinite(x));
  const pods = fin(rs.map((r) => r.podsAvailable));
  const mem = fin(rs.map((r) => r.memoryShare));
  return {
    ...mean,
    logs: Object.fromEntries(topLogs),
    // A 402 is the card being declined: the shop worked. Failed checkouts without them, for verdicts.
    checkoutFailedExcept402: combine(rs.map((r) => r.checkout.failed - (r.checkout.byError['402'] ?? 0)), false),
    podsAvailableMin: pods.length ? Math.min(...pods) : null,
    memoryShareMax: mem.length ? Math.max(...mem) : null,
    readings: rs.length,
  };
}

function summarize(raw: { seeds: number[]; situations: Record<string, Record<number, Reading[]>>; actions: Record<string, Record<number, ActionResult>> } & Record<string, unknown>) {
  const windows = (rs: Reading[], ws: [string, number, number][]) => Object.fromEntries(ws.map(([name, from, to]) => [name, summarizeWindow(rs.filter((r) => r.t > from + 1e-9 && r.t <= to + 1e-9))]));
  const { situations, actions, ...meta } = raw;
  return {
    ...meta,
    windows: { situation: SITUATION_WINDOWS, action: ACTION_WINDOWS, recurrence: 'first and last 3 readings (one 30 s reading every 10 virtual minutes)' },
    situations: Object.fromEntries(Object.entries(situations).map(([id, bySeed]) => [id, Object.fromEntries(Object.entries(bySeed).map(([s, rs]) => [s, windows(rs, SITUATION_WINDOWS)]))])),
    actions: Object.fromEntries(Object.entries(actions).map(([key, bySeed]) => [key, Object.fromEntries(Object.entries(bySeed).map(([s, r]) => [s, {
      ...windows(r.after, ACTION_WINDOWS),
      ...(r.recurrence?.length ? { recurrenceFirst: summarizeWindow(r.recurrence.slice(0, 3)), recurrenceLast: summarizeWindow(r.recurrence.slice(-3)) } : {}),
    }]))])),
  };
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const from = arg('summarize');
  if (from) {
    // Summarize an earlier raw run instead of running again.
    const summary = JSON.stringify(summarize(JSON.parse(readFileSync(from, 'utf8'))));
    const file = arg('summary');
    if (file) writeFileSync(file, summary);
    else process.stdout.write(summary);
    return;
  }
  const design = JSON.parse(readFileSync(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8')) as {
    nodes: Record<string, DesignNode>;
    designMeta: { states: Record<string, SystemState> };
  };
  const seeds = (arg('seeds') ?? '42,7').split(',').map(Number);
  const only = arg('only')?.split(',');
  const recurrenceMin = Number(arg('recurrence-min') ?? 120);
  const ids = Object.keys(design.nodes).filter((id) => design.nodes[id]!.stage <= 2 && (!only || only.includes(id)));
  const states = design.designMeta.states;

  const situations: Record<string, Record<number, Reading[]>> = {};
  const actions: Record<string, Record<number, ActionResult>> = {};
  const jobs = Number(arg('jobs') ?? 1);
  if (jobs > 1) {
    const dir = mkdtempSync(join(tmpdir(), 'sim-audit-'));
    const queue = [...ids];
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const file = join(dir, `${id}.json`);
        const args = [process.argv[1]!, '--only', id, '--seeds', seeds.join(','), '--recurrence-min', String(recurrenceMin), '--out', file];
        const code = await new Promise<number | null>((r) => spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'inherit'] }).on('exit', r));
        if (code !== 0) throw new Error(`audit of ${id} exited with ${code}`);
        const part = JSON.parse(readFileSync(file, 'utf8')) as { situations: typeof situations; actions: typeof actions };
        Object.assign(situations, part.situations);
        Object.assign(actions, part.actions);
      }
    };
    await Promise.all(Array.from({ length: jobs }, worker));
    rmSync(dir, { recursive: true });
  }
  for (const id of jobs > 1 ? [] : ids) {
    const node = design.nodes[id]!;
    situations[id] = {};
    for (const seed of seeds) {
      const t = Date.now();
      situations[id][seed] = await situation(node, states[id]!, seed);
      process.stderr.write(`${id} seed ${seed}: situation ${((Date.now() - t) / 1000).toFixed(1)} s\n`);
    }
    for (const [i, c] of node.choices.entries()) {
      const key = `${id} ${'ABCD'[i]}`;
      actions[key] = {};
      for (const seed of seeds) {
        const t = Date.now();
        actions[key][seed] = await action(node, states[id]!, states[c.target]!, seed, seed === seeds[0] ? recurrenceMin : 0);
        process.stderr.write(`${key} seed ${seed}: ${((Date.now() - t) / 1000).toFixed(1)} s\n`);
      }
    }
  }

  const order = (keys: string[]) => keys.sort((a, b) => ids.indexOf(a.split(' ')[0]!) - ids.indexOf(b.split(' ')[0]!) || a.localeCompare(b));
  const sorted = <T>(o: Record<string, T>) => Object.fromEntries(order(Object.keys(o)).map((k) => [k, o[k]!]));
  const out = { generatedAt: new Date().toISOString(), seeds, sampleSec: SAMPLE_SEC, situationMin: SITUATION_MIN, beforeActionMin: BEFORE_ACTION_MIN, afterMin: AFTER_MIN, recurrenceMin, situations: sorted(situations), actions: sorted(actions) };
  const file = arg('out');
  if (file) writeFileSync(file, JSON.stringify(out));
  const summaryFile = arg('summary');
  if (summaryFile) writeFileSync(summaryFile, JSON.stringify(summarize(out)));
  if (!file && !summaryFile) process.stdout.write(JSON.stringify(out));
}

await main();
