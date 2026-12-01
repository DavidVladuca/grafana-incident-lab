// An in-memory stand-in for Prometheus and Loki, fed by the simulator, that answers the queries the game asks. It lets
// the whole game run on simulated time without the lab services (all-paths.paths.ts). It knows only the PromQL and
// LogQL the game uses (server/game/health.ts, effects.ts, closing.ts, shop.ts, debrief.ts); anything else throws.
// Names and labels follow the lab's OTLP to Prometheus naming (docs/telemetry-conventions.md). Rates are the increase
// over the time between the first and last sample in the window, without Prometheus's extrapolation.
import type { Metrics, RouteMetrics, Series } from '../../server/game/metrics.ts';
import type { LogRecord, MetricPoint, Sink } from '../../server/sim/emit/types.ts';

/** The metrics the game reads, by their OpenTelemetry names. */
const KEPT: Record<string, string> = {
  'http.server.request.duration': 'http_server_request_duration_seconds',
  'http.client.request.duration': 'http_client_request_duration_seconds',
  'db.client.connection.pending_requests': 'db_client_connection_pending_requests',
  'db.client.connection.max': 'db_client_connection_max',
  'k8s.container.restarts': 'k8s_container_restarts',
  'k8s.deployment.available': 'k8s_deployment_available',
  'k8s.deployment.desired': 'k8s_deployment_desired',
  'k8s.container.memory_limit': 'k8s_container_memory_limit_bytes',
  'postgresql.index.build.progress': 'postgresql_index_build_progress_ratio',
  'postgresql.connection.max': 'postgresql_connection_max',
  'pgbouncer.clients': 'pgbouncer_clients',
  'redis.keyspace.hits': 'redis_keyspace_hits_total',
};

/** How far back an instant selector looks, as Prometheus does. */
const LOOKBACK_MS = 5 * 60_000;

type Labels = Record<string, string>;

interface Sample {
  t: number;
  /** Start of the cumulative interval: it changes when a counter restarts. */
  start: number;
  v: number;
  /** A histogram's bucket counts (not cumulative across buckets). */
  buckets?: number[];
}

interface Stored {
  labels: Labels;
  bounds?: number[];
  samples: Sample[];
}

interface Run {
  /** By metric name; for a histogram, the name without _bucket or _count. */
  metrics: Map<string, Map<string, Stored>>;
  events: { t: number; reason: string }[];
}

// ------------------------------------------------------------------------------------------ the store

export class OfflineStore implements Sink {
  private runs = new Map<string, Run>();
  private current: Run | null = null;
  private currentId = '';

  /** What the simulator sends from now on belongs to this run. */
  begin(runId: string): void {
    this.current = { metrics: new Map(), events: [] };
    this.currentId = runId;
    this.runs.set(runId, this.current);
  }

  metrics(points: MetricPoint[]): void {
    const run = this.current!;
    for (const p of points) {
      const name = KEPT[p.name];
      if (!name) continue;
      const labels: Labels = {
        job: `wintergear/${p.resource.service}`,
        instance: p.resource.instance,
        service_namespace: 'wintergear',
        service_version: p.resource.version,
        lab_run_id: this.currentId,
      };
      for (const [k, v] of Object.entries(p.attrs)) labels[k.replaceAll('.', '_')] = String(v);
      const key = JSON.stringify(labels);
      let byKey = run.metrics.get(name);
      if (!byKey) run.metrics.set(name, (byKey = new Map()));
      let series = byKey.get(key);
      if (!series) byKey.set(key, (series = { labels, bounds: p.hist?.bounds, samples: [] }));
      series.samples.push({ t: p.timeMs, start: p.startMs, v: p.hist ? p.hist.count : p.value!, buckets: p.hist ? [...p.hist.counts] : undefined });
    }
  }

  spans(): void {}

  logs(logs: LogRecord[]): void {
    for (const l of logs) if (l.resource.service === 'k8s-events') this.current!.events.push({ t: l.timeMs, reason: String(l.attrs['k8s.event.reason']) });
  }

  async flush(): Promise<void> {}

  /** Prometheus, as the game asks it. */
  prometheus(now: () => number): Metrics & RouteMetrics {
    const series = async (expr: string, atMs = now()): Promise<Series[]> => {
      const result = this.evaluate(parse(expr), atMs);
      const items = typeof result === 'number' ? [{ labels: {}, value: result }] : result;
      return items.filter((s) => Number.isFinite(s.value));
    };
    return { series, query: async (expr, atMs) => (await series(expr, atMs))[0]?.value ?? null };
  }

  /** Loki, as the game asks it: counting Kubernetes events of a run. */
  loki(now: () => number): Metrics {
    return {
      query: async (expr, atMs = now()) => {
        const m = /^sum\(count_over_time\(\{service_name="k8s-events"\} \| lab_run_id="([^"]+)" \| k8s_event_reason="([^"]+)" \[(\d+)s\]\)\)$/.exec(expr);
        if (!m) throw new Error(`The offline store cannot answer: ${expr}`);
        const [, runId, reason, sec] = m;
        const count = this.runs.get(runId)?.events.filter((e) => e.reason === reason && e.t > atMs - Number(sec) * 1000 && e.t <= atMs).length ?? 0;
        return count || null;
      },
    };
  }

  // ---------------------------------------------------------------------------------------- evaluation

  /** The stored series a selector names, with the samples between two moments (or none: `from` null). */
  private select(node: Selector, from: number, to: number): { labels: Labels; samples: Sample[] }[] {
    const bucket = node.name.endsWith('_bucket');
    const base = node.name.replace(/_(bucket|count)$/, '');
    const histogram = base !== node.name && Object.values(KEPT).includes(base);
    const name = histogram ? base : node.name;
    if (!Object.values(KEPT).includes(name)) throw new Error(`The offline store keeps no ${node.name}`);
    const run = node.matchers.find((m) => m.label === 'lab_run_id' && m.op === '=')?.value;
    if (!run) throw new Error('Every query must name its run');
    const out: { labels: Labels; samples: Sample[] }[] = [];
    for (const stored of this.runs.get(run)?.metrics.get(name)?.values() ?? []) {
      if (!node.matchers.every((m) => matches(stored.labels[m.label] ?? '', m))) continue;
      const samples = between(stored.samples, from, to);
      if (!samples.length) continue;
      if (!bucket) {
        out.push({ labels: stored.labels, samples });
        continue;
      }
      const bounds = [...stored.bounds!.map(String), '+Inf'];
      bounds.forEach((le, i) => {
        out.push({
          labels: { ...stored.labels, le },
          samples: samples.map((s) => ({ t: s.t, start: s.start, v: s.buckets!.slice(0, i + 1).reduce((a, b) => a + b, 0) })),
        });
      });
    }
    return out;
  }

  private evaluate(node: Node, at: number): Value {
    switch (node.kind) {
      case 'number':
        return node.value;
      case 'vector':
        return [{ labels: {}, value: node.value }];
      case 'selector':
        return this.select(node, at - LOOKBACK_MS, at).map((s) => ({ labels: s.labels, value: s.samples.at(-1)!.v }));
      case 'call': {
        const { fn, of } = node;
        let series: { labels: Labels; samples: Sample[] }[];
        if (of.kind === 'range') series = this.select(of.selector, at - of.ms, at);
        else {
          // A subquery: the inner expression at every step in the window.
          const byLabels = new Map<string, { labels: Labels; samples: Sample[] }>();
          for (let t = Math.floor(at / of.stepMs) * of.stepMs; t > at - of.ms; t -= of.stepMs) {
            for (const item of asVector(this.evaluate(of.inner, t))) {
              const key = JSON.stringify(item.labels);
              let s = byLabels.get(key);
              if (!s) byLabels.set(key, (s = { labels: item.labels, samples: [] }));
              s.samples.unshift({ t, start: 0, v: item.value });
            }
          }
          series = [...byLabels.values()];
        }
        return series.flatMap(({ labels, samples }) => {
          const values = samples.map((s) => s.v);
          if (fn === 'max_over_time') return [{ labels, value: Math.max(...values) }];
          if (fn === 'min_over_time') return [{ labels, value: Math.min(...values) }];
          if (fn === 'last_over_time') return [{ labels, value: values.at(-1)! }];
          const grown = increaseOf(samples);
          if (!grown) return [];
          const perSec = grown.increase / grown.sec;
          return [{ labels, value: fn === 'rate' ? perSec : perSec * ((of as RangeNode).ms / 1000) }];
        });
      }
      case 'aggregate': {
        const groups = new Map<string, { labels: Labels; values: number[] }>();
        for (const item of asVector(this.evaluate(node.of, at))) {
          const labels = Object.fromEntries(node.by.filter((l) => l in item.labels).map((l) => [l, item.labels[l]]));
          const key = JSON.stringify(labels);
          let g = groups.get(key);
          if (!g) groups.set(key, (g = { labels, values: [] }));
          g.values.push(item.value);
        }
        const fold = node.op === 'sum' ? (v: number[]) => v.reduce((a, b) => a + b, 0) : node.op === 'max' ? (v: number[]) => Math.max(...v) : (v: number[]) => Math.min(...v);
        return [...groups.values()].map((g) => ({ labels: g.labels, value: fold(g.values) }));
      }
      case 'quantile':
        return quantiles(node.q, asVector(this.evaluate(node.of, at)));
      case 'binary': {
        const left = this.evaluate(node.left, at);
        const right = this.evaluate(node.right, at);
        if (node.op === 'or') {
          const have = asVector(left);
          const keys = new Set(have.map((s) => keyOf(s.labels)));
          return [...have, ...asVector(right).filter((s) => !keys.has(keyOf(s.labels)))];
        }
        const op = OPERATORS[node.op];
        if (typeof left === 'number' && typeof right === 'number') return op(left, right);
        if (typeof right === 'number') return asVector(left).map((s) => ({ labels: s.labels, value: op(s.value, right) }));
        if (typeof left === 'number') return right.map((s) => ({ labels: s.labels, value: op(left, s.value) }));
        const other = new Map(right.map((s) => [keyOf(s.labels), s.value]));
        return left.flatMap((s) => (other.has(keyOf(s.labels)) ? [{ labels: s.labels, value: op(s.value, other.get(keyOf(s.labels))!) }] : []));
      }
      case 'range':
      case 'subquery':
        throw new Error('A range needs a function over it');
    }
  }
}

type Value = number | Series[];
const asVector = (v: Value): Series[] => (typeof v === 'number' ? [{ labels: {}, value: v }] : v);
const keyOf = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));

const OPERATORS: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
  '/': (a, b) => a / b,
  '==bool': (a, b) => (a === b ? 1 : 0),
};

/** Samples after `from` up to `to`; the list is in time order. */
function between(samples: Sample[], from: number, to: number): Sample[] {
  const firstAfter = (t: number) => {
    let lo = 0;
    let hi = samples.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].t <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return samples.slice(firstAfter(from), firstAfter(to));
}

/** How much a counter grew between its first and last sample, allowing for restarts; null with fewer than two. */
function increaseOf(samples: Sample[]): { increase: number; sec: number } | null {
  if (samples.length < 2) return null;
  let increase = 0;
  for (let i = 1; i < samples.length; i++) {
    const [prev, now] = [samples[i - 1], samples[i]];
    increase += now.start !== prev.start || now.v < prev.v ? now.v : now.v - prev.v;
  }
  return { increase, sec: (samples.at(-1)!.t - samples[0].t) / 1000 };
}

/** histogram_quantile: linear within the bucket that holds the rank. */
function quantiles(q: number, items: Series[]): Series[] {
  const groups = new Map<string, { labels: Labels; buckets: [number, number][] }>();
  for (const { labels, value } of items) {
    const { le, ...rest } = labels;
    const key = keyOf(rest);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { labels: rest, buckets: [] }));
    g.buckets.push([le === '+Inf' ? Infinity : Number(le), value]);
  }
  return [...groups.values()].map(({ labels, buckets }) => {
    buckets.sort((a, b) => a[0] - b[0]);
    const total = buckets.at(-1)![1];
    if (!(total > 0)) return { labels, value: NaN };
    const rank = q * total;
    const i = buckets.findIndex(([, count]) => count >= rank);
    if (buckets[i][0] === Infinity) return { labels, value: buckets[i - 1]?.[0] ?? NaN };
    const [lower, below] = i > 0 ? buckets[i - 1] : [0, 0];
    const [upper, count] = buckets[i];
    return { labels, value: lower + ((upper - lower) * (rank - below)) / (count - below) };
  });
}

// ------------------------------------------------------------------------------------------ parsing

interface Matcher {
  label: string;
  op: '=' | '!=' | '=~';
  value: string;
}
interface Selector {
  kind: 'selector';
  name: string;
  matchers: Matcher[];
}
interface RangeNode {
  kind: 'range';
  selector: Selector;
  ms: number;
}
interface Subquery {
  kind: 'subquery';
  inner: Node;
  ms: number;
  stepMs: number;
}
type Node =
  | Selector
  | RangeNode
  | Subquery
  | { kind: 'number'; value: number }
  | { kind: 'vector'; value: number }
  | { kind: 'call'; fn: string; of: RangeNode | Subquery }
  | { kind: 'aggregate'; op: 'sum' | 'max' | 'min'; by: string[]; of: Node }
  | { kind: 'quantile'; q: number; of: Node }
  | { kind: 'binary'; op: string; left: Node; right: Node };

const matches = (value: string, m: Matcher) =>
  m.op === '=' ? value === m.value : m.op === '!=' ? value !== m.value : new RegExp(`^(?:${m.value})$`).test(value);

const FUNCTIONS = new Set(['rate', 'increase', 'max_over_time', 'min_over_time', 'last_over_time']);
const parsed = new Map<string, Node>();

export function parse(expr: string): Node {
  const known = parsed.get(expr);
  if (known) return known;
  const tokens = expr.match(/"(?:[^"\\]|\\.)*"|=~|!=|==|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|\S/g) ?? [];
  let at = 0;
  const peek = () => tokens[at];
  const take = (expected?: string) => {
    const token = tokens[at++];
    if (token === undefined || (expected !== undefined && token !== expected)) throw new Error(`Cannot read the query at "${token}" (expected ${expected}): ${expr}`);
    return token;
  };
  const duration = () => {
    const n = Number(take());
    const unit = take();
    if (unit !== 's' && unit !== 'm') throw new Error(`Unknown duration in ${expr}`);
    return n * (unit === 's' ? 1000 : 60_000);
  };

  const binary = (next: () => Node, ops: string[]) => () => {
    let node = next();
    while (ops.includes(peek())) {
      let op = take();
      if (op === '==') {
        take('bool');
        op = '==bool';
      }
      node = { kind: 'binary', op, left: node, right: next() };
    }
    return node;
  };

  function primary(): Node {
    const node = atom();
    if (peek() !== '[') return node;
    take('[');
    const ms = duration();
    if (peek() === ':') {
      take(':');
      const stepMs = duration();
      take(']');
      return { kind: 'subquery', inner: node, ms, stepMs };
    }
    take(']');
    if (node.kind !== 'selector') throw new Error(`Only a selector takes a plain range: ${expr}`);
    return { kind: 'range', selector: node, ms };
  }

  function atom(): Node {
    const token = take();
    if (token === '(') {
      const inner = expression();
      take(')');
      return inner;
    }
    if (/^\d/.test(token)) return { kind: 'number', value: Number(token) };
    if (token === 'vector') {
      take('(');
      const value = Number(take());
      take(')');
      return { kind: 'vector', value };
    }
    if (token === 'sum' || token === 'max' || token === 'min') {
      const by: string[] = [];
      if (peek() === 'by') {
        take('by');
        take('(');
        while (peek() !== ')') {
          by.push(take());
          if (peek() === ',') take(',');
        }
        take(')');
      }
      take('(');
      const of = expression();
      take(')');
      return { kind: 'aggregate', op: token, by, of };
    }
    if (FUNCTIONS.has(token)) {
      take('(');
      const of = expression();
      take(')');
      if (of.kind !== 'range' && of.kind !== 'subquery') throw new Error(`${token} needs a range: ${expr}`);
      return { kind: 'call', fn: token, of };
    }
    if (token === 'histogram_quantile') {
      take('(');
      const q = Number(take());
      take(',');
      const of = expression();
      take(')');
      return { kind: 'quantile', q, of };
    }
    take('{');
    const matchers: Matcher[] = [];
    while (peek() !== '}') {
      const label = take();
      const op = take() as Matcher['op'];
      if (!['=', '!=', '=~'].includes(op)) throw new Error(`Unknown matcher ${op} in ${expr}`);
      matchers.push({ label, op, value: take().slice(1, -1) });
      if (peek() === ',') take(',');
    }
    take('}');
    return { kind: 'selector', name: token, matchers };
  }

  const multiplied = binary(primary, ['*', '/']);
  const added = binary(multiplied, ['+', '-']);
  const compared = binary(added, ['==']);
  const expression: () => Node = binary(compared, ['or']);

  const node = expression();
  if (at !== tokens.length) throw new Error(`Cannot read the rest of the query: ${expr}`);
  parsed.set(expr, node);
  return node;
}
