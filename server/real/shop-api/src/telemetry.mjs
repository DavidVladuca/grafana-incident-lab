// OpenTelemetry setup for shop-api. Names, units and attributes follow docs/telemetry-conventions.md exactly.
// The SDK is configured by hand (no auto-instrumentation): the HTTP instrumentation does not know our route templates and the
// pg instrumentation names spans differently from the catalogue ("SELECT reservations"), so the app records them itself.
import { context, metrics, trace, SpanStatusCode, SpanKind, TraceFlags, isSpanContextValid } from '@opentelemetry/api';
import { SeverityNumber, logs } from '@opentelemetry/api-logs';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { JsonMetricsSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { TracerProvider } from '@opentelemetry/sdk-trace';

export { context, metrics, trace, SpanStatusCode, SpanKind };

const SAMPLE_RATE = 0.01; // head sampling of ordinary requests; failed requests are always kept (up to a cap)
const ERROR_TRACES_PER_10S = 6; // per error type, so rare errors are not crowded out by common ones

export const HTTP_BOUNDS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.75, 1, 1.5, 2, 3, 4, 4.5, 5, 5.5, 6, 8, 10, 15];
export const DB_BOUNDS = [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

// ---- exemplars
// The OpenTelemetry JS metrics SDK (3.1.1) has no exemplar support, so the app keeps the latest observation that belongs to a kept
// (sampled) trace per histogram series, and the exporter below attaches it to the matching OTLP data point. The value, time and
// trace are the real ones of a real request, and the trace is always exported.
const attrKey = (name, attrs) => `${name}|${Object.entries(attrs).map(([k, v]) => `${k}=${v}`).sort().join(',')}`;
const jsonValue = (v) => v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue;
const exemplarStore = new Map();

/** Record a histogram value and, when the request's trace is sampled, remember it as the series' exemplar. */
export function recordWithExemplar(histogram, name, value, attrs, ctx) {
  histogram.record(value, attrs, ctx);
  const sc = trace.getSpan(ctx)?.spanContext();
  if (sc && sc.traceFlags & TraceFlags.SAMPLED) exemplarStore.set(attrKey(name, attrs), { value, time: Date.now(), traceId: sc.traceId, spanId: sc.spanId });
}

/** OTLP/HTTP JSON exporter for metrics that adds the stored exemplars to histogram data points. */
class ExemplarMetricExporter {
  constructor(url) {
    this.url = url;
  }
  export(resourceMetrics, done) {
    try {
      const body = JSON.parse(Buffer.from(JsonMetricsSerializer.serializeRequest(resourceMetrics)).toString());
      for (const rm of body.resourceMetrics) {
        for (const sm of rm.scopeMetrics) {
          for (const m of sm.metrics) {
            for (const dp of m.histogram?.dataPoints ?? []) {
              const attrs = Object.fromEntries(dp.attributes.map((a) => [a.key, jsonValue(a.value)]));
              const key = attrKey(m.name, attrs);
              const ex = exemplarStore.get(key);
              if (!ex) continue;
              exemplarStore.delete(key);
              dp.exemplars = [{ timeUnixNano: String(BigInt(ex.time) * 1_000_000n), asDouble: ex.value, traceId: ex.traceId, spanId: ex.spanId, filteredAttributes: [] }];
            }
          }
        }
      }
      fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
        .then((r) => done({ code: r.ok ? 0 : 1 }))
        .catch((error) => done({ code: 1, error }));
    } catch (error) {
      done({ code: 1, error });
    }
  }
  forceFlush() {
    return Promise.resolve();
  }
  shutdown() {
    return Promise.resolve();
  }
}

/** Sampler: 1% of root spans are sampled; everything else is recorded but not sampled, so the processor can still keep failed requests. */
class KeepErrorsSampler {
  shouldSample(ctx) {
    const parent = trace.getSpanContext(ctx);
    if (parent && isSpanContextValid(parent)) {
      return { decision: parent.traceFlags & TraceFlags.SAMPLED ? 2 : 1 };
    }
    return { decision: Math.random() < SAMPLE_RATE ? 2 : 1 };
  }
  toString() {
    return 'KeepErrorsSampler';
  }
}

/** Buffers the spans of each request until its root span ends, then exports the trace if it was sampled or failed. */
class RequestTraceProcessor {
  constructor(exporter) {
    this.exporter = exporter;
    this.open = new Map(); // traceId -> spans
    this.outbox = [];
    this.errorBudget = new Map();
    this.windowStart = Date.now();
    this.timer = setInterval(() => this.flush(), 5000);
    this.timer.unref();
  }
  onStart() {}
  onEnding() {}
  onEnd(span) {
    const id = span.spanContext().traceId;
    let spans = this.open.get(id);
    if (!spans) this.open.set(id, (spans = []));
    spans.push(span);
    if (span.parentSpanContext || span.parentSpanId) return; // not the root
    this.open.delete(id);
    const sampled = (span.spanContext().traceFlags & TraceFlags.SAMPLED) !== 0;
    let keep = sampled;
    if (!keep && span.status.code === SpanStatusCode.ERROR) {
      const now = Date.now();
      if (now - this.windowStart > 10000) {
        this.errorBudget.clear();
        this.windowStart = now;
      }
      const type = String(span.attributes['error.type'] ?? 'error');
      const used = this.errorBudget.get(type) ?? 0;
      if (used < ERROR_TRACES_PER_10S) {
        this.errorBudget.set(type, used + 1);
        keep = true;
      }
    }
    if (keep) this.outbox.push(...spans);
    if (this.open.size > 5000) this.open.clear(); // requests that never ended
  }
  flush() {
    while (this.outbox.length) {
      const batch = this.outbox.splice(0, 256);
      this.exporter.export(batch, () => {});
    }
  }
  forceFlush() {
    this.flush();
    return Promise.resolve();
  }
  shutdown() {
    this.flush();
    return Promise.resolve();
  }
}

export function setupTelemetry({ endpoint, version, instance }) {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const resource = resourceFromAttributes({
    'service.name': 'shop-api',
    'service.namespace': 'wintergear',
    'service.version': version,
    'service.instance.id': instance,
    'deployment.environment.name': 'production',
    'cloud.region': 'eu-west-1',
    'k8s.namespace.name': 'wintergear',
    'k8s.deployment.name': 'shop-api',
    'k8s.pod.name': instance,
    'k8s.container.name': 'shop-api',
  });

  const meterProvider = new MeterProvider({
    resource,
    readers: [new PeriodicExportingMetricReader({ exporter: new ExemplarMetricExporter(`${endpoint}/v1/metrics`), exportIntervalMillis: 10000 })],
  });
  metrics.setGlobalMeterProvider(meterProvider);

  const tracerProvider = new TracerProvider({
    resource,
    sampler: new KeepErrorsSampler(),
    spanProcessors: [new RequestTraceProcessor(new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }))],
  });
  trace.setGlobalTracerProvider(tracerProvider);

  const loggerProvider = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${endpoint}/v1/logs` }), scheduledDelayMillis: 3000 })],
  });
  logs.setGlobalLoggerProvider(loggerProvider);

  const flushAll = async () => {
    await Promise.allSettled([meterProvider.forceFlush(), tracerProvider.forceFlush(), loggerProvider.forceFlush()]);
  };
  return { meter: metrics.getMeter('shop'), tracer: trace.getTracer('shop'), logger: logs.getLogger('shop'), flushAll };
}

const LEVELS = { INFO: SeverityNumber.INFO, WARN: SeverityNumber.WARN, ERROR: SeverityNumber.ERROR };
export function makeLogger(logger) {
  return (level, body, attributes = {}) => {
    logger.emit({ severityText: level, severityNumber: LEVELS[level], body, attributes, context: context.active() });
  };
}
