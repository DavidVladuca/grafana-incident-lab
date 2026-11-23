// OTLP/HTTP JSON encoders. Hand-built (no OpenTelemetry SDK): see the step 2 plan for why.
// int64 values are strings, as in the OTLP JSON mapping.

import type { Attrs, AttrValue, LogRecord, MetricPoint, ResourceDesc, Severity, SpanKind, SpanRecord } from './types.ts';

/** Attributes shared by every resource of a run. */
export interface RunContext {
  runId: string;
  namespace: string;
  environment: string;
  region: string;
}

export const DEFAULT_CONTEXT: Omit<RunContext, 'runId'> = {
  namespace: 'wintergear',
  environment: 'production',
  region: 'eu-west-1',
};

type OtlpValue = { stringValue: string } | { boolValue: boolean } | { intValue: string } | { doubleValue: number };
interface OtlpAttr {
  key: string;
  value: OtlpValue;
}

export function anyValue(v: AttrValue): OtlpValue {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

export function encodeAttrs(attrs: Attrs | undefined): OtlpAttr[] {
  if (!attrs) return [];
  return Object.entries(attrs).map(([key, v]) => ({ key, value: anyValue(v) }));
}

/** Epoch milliseconds (fractional allowed) to a nanosecond string. */
export function toNano(ms: number): string {
  return (BigInt(Math.round(ms * 1000)) * 1000n).toString();
}

export function encodeResource(r: ResourceDesc, ctx: RunContext) {
  const attrs: Attrs = {
    'service.name': r.service,
    'service.namespace': ctx.namespace,
    'service.version': r.version,
    'service.instance.id': r.instance,
    'deployment.environment.name': ctx.environment,
    'cloud.region': ctx.region,
    'lab.run_id': ctx.runId,
    ...r.extra,
  };
  return { attributes: encodeAttrs(attrs) };
}

const resourceKey = (r: ResourceDesc) => `${r.service}|${r.version}|${r.instance}`;

function groupByResource<T extends { resource: ResourceDesc }>(items: T[]): Map<string, { resource: ResourceDesc; items: T[] }> {
  const groups = new Map<string, { resource: ResourceDesc; items: T[] }>();
  for (const item of items) {
    const k = resourceKey(item.resource);
    let g = groups.get(k);
    if (!g) {
      g = { resource: item.resource, items: [] };
      groups.set(k, g);
    }
    g.items.push(item);
  }
  return groups;
}

const SCOPE = { name: 'shop' };

function encodeExemplars(p: MetricPoint) {
  return (p.hist?.exemplars ?? []).map((e) => ({ timeUnixNano: toNano(e.timeMs), asDouble: e.value, traceId: e.traceId, spanId: e.spanId }));
}

export function encodeMetrics(points: MetricPoint[], ctx: RunContext) {
  const resourceMetrics = [];
  for (const { resource, items } of groupByResource(points).values()) {
    // One OTLP metric per (name, unit, kind, monotonic); data points keep their input order.
    const metrics = new Map<string, { name: string; unit: string; description?: string; kind: MetricPoint['kind']; monotonic?: boolean; points: MetricPoint[] }>();
    for (const p of items) {
      const k = `${p.name}|${p.unit}|${p.kind}|${p.monotonic ?? ''}`;
      let m = metrics.get(k);
      if (!m) {
        m = { name: p.name, unit: p.unit, description: p.description, kind: p.kind, monotonic: p.monotonic, points: [] };
        metrics.set(k, m);
      }
      m.points.push(p);
    }
    const encoded = [...metrics.values()].map((m) => {
      const head = { name: m.name, unit: m.unit, ...(m.description ? { description: m.description } : {}) };
      if (m.kind === 'gauge') {
        return {
          ...head,
          gauge: { dataPoints: m.points.map((p) => ({ attributes: encodeAttrs(p.attrs), timeUnixNano: toNano(p.timeMs), asDouble: p.value ?? 0 })) },
        };
      }
      if (m.kind === 'sum') {
        return {
          ...head,
          sum: {
            aggregationTemporality: 2,
            isMonotonic: m.monotonic === true,
            dataPoints: m.points.map((p) => ({ attributes: encodeAttrs(p.attrs), startTimeUnixNano: toNano(p.startMs), timeUnixNano: toNano(p.timeMs), asDouble: p.value ?? 0 })),
          },
        };
      }
      return {
        ...head,
        histogram: {
          aggregationTemporality: 2,
          dataPoints: m.points.map((p) => {
            const h = p.hist!;
            const ex = encodeExemplars(p);
            return {
              attributes: encodeAttrs(p.attrs),
              startTimeUnixNano: toNano(p.startMs),
              timeUnixNano: toNano(p.timeMs),
              count: String(h.count),
              sum: h.sum,
              bucketCounts: h.counts.map(String),
              explicitBounds: h.bounds,
              ...(h.count > 0 && h.min !== undefined ? { min: h.min, max: h.max } : {}),
              ...(ex.length ? { exemplars: ex } : {}),
            };
          }),
        },
      };
    });
    resourceMetrics.push({ resource: encodeResource(resource, ctx), scopeMetrics: [{ scope: SCOPE, metrics: encoded }] });
  }
  return { resourceMetrics };
}

const SPAN_KIND: Record<SpanKind, number> = { internal: 1, server: 2, client: 3 };

export function encodeSpans(spans: SpanRecord[], ctx: RunContext) {
  const resourceSpans = [];
  for (const { resource, items } of groupByResource(spans).values()) {
    resourceSpans.push({
      resource: encodeResource(resource, ctx),
      scopeSpans: [
        {
          scope: SCOPE,
          spans: items.map((s) => ({
            traceId: s.traceId,
            spanId: s.spanId,
            ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
            name: s.name,
            kind: SPAN_KIND[s.kind],
            startTimeUnixNano: toNano(s.startMs),
            endTimeUnixNano: toNano(s.endMs),
            attributes: encodeAttrs(s.attrs),
            ...(s.events?.length ? { events: s.events.map((e) => ({ timeUnixNano: toNano(e.timeMs), name: e.name, attributes: encodeAttrs(e.attrs) })) } : {}),
            status: s.error ? { code: 2, ...(s.statusMessage ? { message: s.statusMessage } : {}) } : { code: 0 },
          })),
        },
      ],
    });
  }
  return { resourceSpans };
}

const SEVERITY: Record<Severity, number> = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17, FATAL: 21 };

export function encodeLogs(logs: LogRecord[], ctx: RunContext) {
  const resourceLogs = [];
  for (const { resource, items } of groupByResource(logs).values()) {
    resourceLogs.push({
      resource: encodeResource(resource, ctx),
      scopeLogs: [
        {
          scope: SCOPE,
          logRecords: items.map((l) => ({
            timeUnixNano: toNano(l.timeMs),
            severityNumber: SEVERITY[l.severity],
            severityText: l.severity,
            body: { stringValue: l.body },
            attributes: encodeAttrs(l.attrs),
            ...(l.traceId ? { traceId: l.traceId } : {}),
            ...(l.spanId ? { spanId: l.spanId } : {}),
          })),
        },
      ],
    });
  }
  return { resourceLogs };
}
