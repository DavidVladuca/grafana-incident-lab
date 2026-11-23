// Batches telemetry and sends it to the collector as OTLP/HTTP JSON.
// One retry per request; on a second failure the batch is dropped and counted.

import { encodeLogs, encodeMetrics, encodeSpans, type RunContext } from './otlp.ts';
import type { LogRecord, MetricPoint, Sink, SpanRecord } from './types.ts';

export interface ExporterStats {
  sent: { metrics: number; spans: number; logs: number };
  dropped: { metrics: number; spans: number; logs: number };
  lastError: string | null;
}

export interface ExporterOptions {
  endpoint: string;
  context: () => RunContext;
  /** Max records per HTTP request (backfill can produce many). */
  chunk?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class Exporter implements Sink {
  private metricQ: MetricPoint[] = [];
  private spanQ: SpanRecord[] = [];
  private logQ: LogRecord[] = [];
  readonly stats: ExporterStats = { sent: { metrics: 0, spans: 0, logs: 0 }, dropped: { metrics: 0, spans: 0, logs: 0 }, lastError: null };
  private opts: Required<Omit<ExporterOptions, 'context'>> & { context: () => RunContext };

  constructor(opts: ExporterOptions) {
    this.opts = { chunk: 3000, retryDelayMs: 500, timeoutMs: 10_000, fetchImpl: fetch, ...opts };
  }

  metrics(points: MetricPoint[]): void {
    for (const p of points) this.metricQ.push(p);
  }

  spans(spans: SpanRecord[]): void {
    for (const s of spans) this.spanQ.push(s);
  }

  logs(logs: LogRecord[]): void {
    for (const l of logs) this.logQ.push(l);
  }

  async flush(): Promise<void> {
    const ctx = this.opts.context();
    const metrics = this.metricQ;
    const spans = this.spanQ;
    const logs = this.logQ;
    this.metricQ = [];
    this.spanQ = [];
    this.logQ = [];
    await this.sendAll('metrics', metrics, (b) => encodeMetrics(b, ctx));
    await this.sendAll('traces', spans, (b) => encodeSpans(b, ctx));
    await this.sendAll('logs', logs, (b) => encodeLogs(b, ctx));
  }

  private async sendAll<T>(path: 'metrics' | 'traces' | 'logs', items: T[], encode: (batch: T[]) => unknown): Promise<void> {
    const key = path === 'traces' ? 'spans' : path;
    for (let i = 0; i < items.length; i += this.opts.chunk) {
      const batch = items.slice(i, i + this.opts.chunk);
      const body = JSON.stringify(encode(batch));
      if (await this.post(path, body)) this.stats.sent[key] += batch.length;
      else this.stats.dropped[key] += batch.length;
    }
  }

  private async post(path: string, body: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.opts.fetchImpl(`${this.opts.endpoint}/v1/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(this.opts.timeoutMs),
        });
        if (res.ok) return true;
        this.stats.lastError = `${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
        // 4xx (except 429) will not get better by retrying.
        if (res.status >= 400 && res.status < 500 && res.status !== 429) return false;
      } catch (e) {
        this.stats.lastError = `${path}: ${(e as Error).message}`;
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, this.opts.retryDelayMs));
    }
    return false;
  }
}
