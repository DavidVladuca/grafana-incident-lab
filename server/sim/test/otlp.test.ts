import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { Exporter } from '../emit/exporter.ts';
import { encodeLogs, encodeMetrics, encodeSpans, toNano, type RunContext } from '../emit/otlp.ts';
import { MetricRegistry } from '../emit/registry.ts';
import type { ResourceDesc } from '../emit/types.ts';
import { VirtualClock } from '../util/clock.ts';
import { IdGen } from '../util/ids.ts';
import { Rng } from '../util/rng.ts';

const ctx: RunContext = { runId: 'r-test-1', namespace: 'wintergear', environment: 'production', region: 'eu-west-1' };
const res: ResourceDesc = { service: 'shop-api', version: '2026.11.2', instance: 'shop-api-abc-x1', extra: { 'k8s.pod.name': 'shop-api-abc-x1' } };

describe('Rng', () => {
  it('is deterministic per seed and differs across seeds', () => {
    const a = new Rng('seed-1');
    const b = new Rng('seed-1');
    const c = new Rng('seed-2');
    const sa = Array.from({ length: 20 }, () => a.u32());
    expect(Array.from({ length: 20 }, () => b.u32())).toEqual(sa);
    expect(Array.from({ length: 20 }, () => c.u32())).not.toEqual(sa);
  });

  it('forks are independent of how much the parent has consumed', () => {
    const a = new Rng('s');
    const b = new Rng('s');
    for (let i = 0; i < 100; i++) a.float();
    expect(a.fork('x').u32()).toBe(b.fork('x').u32());
    expect(a.fork('x').u32()).not.toBe(a.fork('y').u32());
  });

  it('has sane distributions', () => {
    const r = new Rng(42);
    const n = 20000;
    let sum = 0;
    let psum = 0;
    let esum = 0;
    for (let i = 0; i < n; i++) {
      sum += r.float();
      psum += r.poisson(4);
      esum += r.exp(2);
    }
    expect(sum / n).toBeGreaterThan(0.49);
    expect(sum / n).toBeLessThan(0.51);
    expect(psum / n).toBeGreaterThan(3.9);
    expect(psum / n).toBeLessThan(4.1);
    expect(esum / n).toBeGreaterThan(1.9);
    expect(esum / n).toBeLessThan(2.1);
    expect(r.binomial(1000, 0.3)).toBeGreaterThan(200);
  });
});

describe('IdGen', () => {
  it('makes valid, deterministic OTLP ids', () => {
    const g = new IdGen(new Rng('ids'));
    const t = g.traceId();
    expect(t).toMatch(/^[0-9a-f]{32}$/);
    expect(g.spanId()).toMatch(/^[0-9a-f]{16}$/);
    expect(g.replicaSetHash()).toMatch(/^[bcdfghjklmnpqrstvwxz2456789]{9}$/);
    expect(new IdGen(new Rng('ids')).traceId()).toBe(t);
  });
});

describe('VirtualClock', () => {
  it('advances only when told to', () => {
    const c = new VirtualClock(1000);
    expect(c.now()).toBe(1000);
    c.advance(500);
    expect(c.now()).toBe(1500);
  });
});

describe('MetricRegistry', () => {
  it('keeps cumulative histograms and resets counters on restart', () => {
    const reg = new MetricRegistry(res, 1_000_000);
    const h = reg.histogram('http.server.request.duration', 's', [0.1, 1], { 'http.route': '/x' });
    const c = reg.counter('shop.orders.placed', '{order}');
    h.record(0.05);
    h.record(0.5, { timeMs: 5, value: 0.5, traceId: 't'.repeat(32), spanId: 's'.repeat(16) });
    h.record(3);
    c.add(2);
    const first = reg.collect(1_005_000);
    const hp = first.find((p) => p.kind === 'histogram')!;
    expect(hp.hist!.counts).toEqual([1, 1, 1]);
    expect(hp.hist!.count).toBe(3);
    expect(hp.hist!.sum).toBeCloseTo(3.55);
    expect(hp.hist!.exemplars).toHaveLength(1);

    h.record(0.01);
    c.add(1);
    const second = reg.collect(1_010_000);
    expect(second.find((p) => p.kind === 'histogram')!.hist!.counts).toEqual([2, 1, 1]);
    expect(second.find((p) => p.kind === 'histogram')!.hist!.exemplars).toBeUndefined();
    expect(second.find((p) => p.name === 'shop.orders.placed')!.value).toBe(3);

    reg.reset(1_012_000);
    const third = reg.collect(1_015_000);
    expect(third.find((p) => p.name === 'shop.orders.placed')!.value).toBe(0);
    expect(third.find((p) => p.name === 'shop.orders.placed')!.startMs).toBe(1_012_000);
    expect(third.find((p) => p.kind === 'histogram')!.hist!.count).toBe(0);
  });

  it('emits gauges only once set and up-down counters as non-monotonic sums', () => {
    const reg = new MetricRegistry(res, 0);
    const g = reg.gauge('v8js.memory.heap.used', 'By');
    const u = reg.upDown('db.client.connection.count', '{connection}', { state: 'used' });
    expect(reg.collect(1)).toHaveLength(0);
    g.set(123);
    u.set(7);
    const pts = reg.collect(2);
    expect(pts.find((p) => p.kind === 'gauge')!.value).toBe(123);
    const sum = pts.find((p) => p.kind === 'sum')!;
    expect(sum.monotonic).toBe(false);
    expect(sum.value).toBe(7);
  });
});

describe('OTLP encoding', () => {
  it('converts time to nanosecond strings', () => {
    expect(toNano(1_700_000_000_123)).toBe('1700000000123000000');
    expect(toNano(1.5)).toBe('1500000');
  });

  it('encodes resource attributes per the conventions', () => {
    const reg = new MetricRegistry(res, 1000);
    reg.gauge('v8js.memory.heap.used', 'By').set(5);
    const body = encodeMetrics(reg.collect(2000), ctx);
    const attrs = Object.fromEntries(body.resourceMetrics[0]!.resource.attributes.map((a) => [a.key, Object.values(a.value)[0]]));
    expect(attrs).toMatchObject({
      'service.name': 'shop-api',
      'service.namespace': 'wintergear',
      'service.version': '2026.11.2',
      'service.instance.id': 'shop-api-abc-x1',
      'deployment.environment.name': 'production',
      'cloud.region': 'eu-west-1',
      'lab.run_id': 'r-test-1',
      'k8s.pod.name': 'shop-api-abc-x1',
    });
    expect(attrs['lab.source']).toBeUndefined();
  });

  it('encodes cumulative histograms with exemplars and string int64s', () => {
    const reg = new MetricRegistry(res, 1000);
    const h = reg.histogram('http.server.request.duration', 's', [0.5], { 'http.route': '/a' });
    h.record(0.2, { timeMs: 1500, value: 0.2, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) });
    h.record(2);
    const body = encodeMetrics(reg.collect(2000), ctx);
    const m = body.resourceMetrics[0]!.scopeMetrics[0]!.metrics[0]! as any;
    expect(m.histogram.aggregationTemporality).toBe(2);
    const dp = m.histogram.dataPoints[0];
    expect(dp.count).toBe('2');
    expect(dp.bucketCounts).toEqual(['1', '1']);
    expect(dp.explicitBounds).toEqual([0.5]);
    expect(dp.startTimeUnixNano).toBe('1000000000');
    expect(dp.timeUnixNano).toBe('2000000000');
    expect(dp.exemplars[0]).toMatchObject({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), asDouble: 0.2 });
  });

  it('encodes counters as monotonic cumulative sums', () => {
    const reg = new MetricRegistry(res, 1000);
    reg.counter('shop.orders.placed', '{order}').add(4);
    const m = encodeMetrics(reg.collect(2000), ctx).resourceMetrics[0]!.scopeMetrics[0]!.metrics[0]! as any;
    expect(m.sum).toMatchObject({ aggregationTemporality: 2, isMonotonic: true });
    expect(m.sum.dataPoints[0].asDouble).toBe(4);
  });

  it('encodes spans and logs with ids, kind, status and trace links', () => {
    const traceId = 'c'.repeat(32);
    const spans = encodeSpans(
      [
        { resource: res, traceId, spanId: 'd'.repeat(16), name: 'POST /api/checkout', kind: 'server', startMs: 10, endMs: 20, attrs: { 'http.response.status_code': 503, ok: true }, error: true, statusMessage: 'x', events: [{ timeMs: 12, name: 'circuit_open' }] },
        { resource: res, traceId, spanId: 'e'.repeat(16), parentSpanId: 'd'.repeat(16), name: 'pool.acquire', kind: 'internal', startMs: 10, endMs: 12, attrs: {} },
      ],
      ctx,
    );
    const list = spans.resourceSpans[0]!.scopeSpans[0]!.spans as any[];
    expect(list[0].kind).toBe(2);
    expect(list[0].status.code).toBe(2);
    expect(list[0].attributes).toContainEqual({ key: 'http.response.status_code', value: { intValue: '503' } });
    expect(list[0].events[0].name).toBe('circuit_open');
    expect(list[1].parentSpanId).toBe('d'.repeat(16));

    const logs = encodeLogs([{ resource: res, timeMs: 5, severity: 'ERROR', body: 'boom', attrs: { a: 1.5 }, traceId, spanId: 'd'.repeat(16) }], ctx);
    const rec = logs.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]! as any;
    expect(rec.traceId).toBe(traceId);
    expect(rec.severityNumber).toBe(17);
    expect(rec.body).toEqual({ stringValue: 'boom' });
    expect(rec.attributes[0].value).toEqual({ doubleValue: 1.5 });
  });
});

async function withServer(handler: (req: IncomingMessage, body: string) => number, run: (url: string) => Promise<void>) {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.statusCode = handler(req, body);
      res.end('x');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

describe('Exporter', () => {
  const point = (i: number) => ({ resource: res, name: 'm', unit: '1', kind: 'gauge' as const, attrs: {}, timeMs: i, startMs: 0, value: i });

  it('posts each signal to its OTLP path and chunks large batches', async () => {
    const seen: string[] = [];
    await withServer(
      (req) => {
        seen.push(req.url!);
        return 200;
      },
      async (url) => {
        const ex = new Exporter({ endpoint: url, context: () => ctx, chunk: 2 });
        ex.metrics([point(1), point(2), point(3)]);
        ex.spans([{ resource: res, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 's', kind: 'internal', startMs: 1, endMs: 2, attrs: {} }]);
        ex.logs([{ resource: res, timeMs: 1, severity: 'INFO', body: 'hi', attrs: {} }]);
        await ex.flush();
        expect(seen).toEqual(['/v1/metrics', '/v1/metrics', '/v1/traces', '/v1/logs']);
        expect(ex.stats.sent).toEqual({ metrics: 3, spans: 1, logs: 1 });
        expect(ex.stats.dropped).toEqual({ metrics: 0, spans: 0, logs: 0 });
      },
    );
  });

  it('retries once on a server error, then drops and counts', async () => {
    let calls = 0;
    await withServer(
      () => {
        calls++;
        return calls === 1 ? 503 : 200;
      },
      async (url) => {
        const ex = new Exporter({ endpoint: url, context: () => ctx, retryDelayMs: 1 });
        ex.metrics([point(1)]);
        await ex.flush();
        expect(calls).toBe(2);
        expect(ex.stats.sent.metrics).toBe(1);
      },
    );
    await withServer(
      () => 500,
      async (url) => {
        const ex = new Exporter({ endpoint: url, context: () => ctx, retryDelayMs: 1 });
        ex.metrics([point(1), point(2)]);
        await ex.flush();
        expect(ex.stats.dropped.metrics).toBe(2);
        expect(ex.stats.lastError).toContain('HTTP 500');
      },
    );
  });

  it('drops without throwing when the collector is down', async () => {
    const ex = new Exporter({ endpoint: 'http://127.0.0.1:1', context: () => ctx, retryDelayMs: 1, timeoutMs: 500 });
    ex.logs([{ resource: res, timeMs: 1, severity: 'INFO', body: 'x', attrs: {} }]);
    await ex.flush();
    expect(ex.stats.dropped.logs).toBe(1);
    expect(ex.stats.lastError).not.toBeNull();
  });
});
