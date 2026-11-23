// Neutral telemetry records. The model produces these; otlp.ts encodes them; tests read them directly.

export type AttrValue = string | number | boolean;
export type Attrs = Record<string, AttrValue>;

/** One emitting instance (a pod, postgres-0, ...). Run-level attributes are added by the encoder. */
export interface ResourceDesc {
  service: string;
  version: string;
  instance: string;
  /** Additional resource attributes (k8s.*), never promoted to labels. */
  extra?: Attrs;
}

export interface Exemplar {
  timeMs: number;
  value: number;
  traceId: string;
  spanId: string;
}

export interface HistogramData {
  bounds: number[];
  /** bounds.length + 1 cumulative-since-start bucket counts (not Prometheus-cumulative across buckets). */
  counts: number[];
  sum: number;
  count: number;
  min?: number;
  max?: number;
  exemplars?: Exemplar[];
}

export type MetricKind = 'gauge' | 'sum' | 'histogram';

export interface MetricPoint {
  resource: ResourceDesc;
  name: string;
  unit: string;
  description?: string;
  kind: MetricKind;
  /** For kind 'sum': monotonic counter (true) or up-down counter (false). */
  monotonic?: boolean;
  attrs: Attrs;
  timeMs: number;
  /** Start of the cumulative interval; changes when the process restarts (counter reset). */
  startMs: number;
  value?: number;
  hist?: HistogramData;
}

export interface SpanEvent {
  timeMs: number;
  name: string;
  attrs?: Attrs;
}

export type SpanKind = 'internal' | 'server' | 'client';

export interface SpanRecord {
  resource: ResourceDesc;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: SpanKind;
  startMs: number;
  endMs: number;
  attrs: Attrs;
  error?: boolean;
  statusMessage?: string;
  events?: SpanEvent[];
}

export type Severity = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

export interface LogRecord {
  resource: ResourceDesc;
  timeMs: number;
  severity: Severity;
  body: string;
  attrs: Attrs;
  traceId?: string;
  spanId?: string;
}

/** Where a tick's telemetry goes: the OTLP exporter in production, an in-memory store in tests. */
export interface Sink {
  metrics(points: MetricPoint[]): void;
  spans(spans: SpanRecord[]): void;
  logs(logs: LogRecord[]): void;
  flush(): Promise<void>;
}

export class MemorySink implements Sink {
  metricPoints: MetricPoint[] = [];
  spanRecords: SpanRecord[] = [];
  logRecords: LogRecord[] = [];

  metrics(points: MetricPoint[]): void {
    for (const p of points) this.metricPoints.push(p);
  }

  spans(spans: SpanRecord[]): void {
    for (const s of spans) this.spanRecords.push(s);
  }

  logs(logs: LogRecord[]): void {
    for (const l of logs) this.logRecords.push(l);
  }

  async flush(): Promise<void> {}

  clear(): void {
    this.metricPoints = [];
    this.spanRecords = [];
    this.logRecords = [];
  }
}
