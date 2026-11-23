// Cumulative metric instruments for one emitting instance (one pod, postgres-0, ...).
// A process restart is modelled by reset(): values go back to zero and startMs changes,
// which is exactly what a counter reset looks like to Prometheus.

import type { Attrs, Exemplar, MetricPoint, ResourceDesc } from './types.ts';

interface Meta {
  name: string;
  unit: string;
  attrs: Attrs;
  description?: string;
}

export class Counter {
  value = 0;
  readonly meta: Meta;
  constructor(meta: Meta) {
    this.meta = meta;
  }
  add(v: number): void {
    if (v > 0) this.value += v;
  }
}

/** Current-value instrument: an up-down counter or a gauge. */
export class Level {
  value: number | undefined;
  readonly meta: Meta;
  constructor(meta: Meta) {
    this.meta = meta;
  }
  set(v: number): void {
    this.value = v;
  }
  add(v: number): void {
    this.value = (this.value ?? 0) + v;
  }
}

export class Histogram {
  counts: number[];
  sum = 0;
  count = 0;
  min: number | undefined;
  max: number | undefined;
  exemplar: Exemplar | undefined;
  readonly meta: Meta;
  readonly bounds: number[];
  constructor(meta: Meta, bounds: number[]) {
    this.meta = meta;
    this.bounds = bounds;
    this.counts = new Array(bounds.length + 1).fill(0);
  }
  record(v: number, exemplar?: Exemplar): void {
    this.recordN(v, 1);
    if (exemplar) this.exemplar = exemplar;
  }
  recordN(v: number, n: number): void {
    if (n <= 0) return;
    let i = 0;
    while (i < this.bounds.length && v > this.bounds[i]!) i++;
    this.counts[i]! += n;
    this.sum += v * n;
    this.count += n;
    if (this.min === undefined || v < this.min) this.min = v;
    if (this.max === undefined || v > this.max) this.max = v;
  }
}

function attrKey(attrs: Attrs): string {
  const keys = Object.keys(attrs).sort();
  return keys.map((k) => `${k}=${attrs[k]}`).join(',');
}

export class MetricRegistry {
  readonly resource: ResourceDesc;
  startMs: number;
  private counters = new Map<string, Counter>();
  private levels = new Map<string, { level: Level; monotonic: false; gauge: boolean }>();
  private histograms = new Map<string, Histogram>();

  constructor(resource: ResourceDesc, startMs: number) {
    this.resource = resource;
    this.startMs = startMs;
  }

  counter(name: string, unit: string, attrs: Attrs = {}, description?: string): Counter {
    const key = `${name}|${attrKey(attrs)}`;
    let c = this.counters.get(key);
    if (!c) {
      c = new Counter({ name, unit, attrs, description });
      this.counters.set(key, c);
    }
    return c;
  }

  /** Up-down counter: reported as a non-monotonic cumulative sum, i.e. its current value. */
  upDown(name: string, unit: string, attrs: Attrs = {}, description?: string): Level {
    return this.level(name, unit, attrs, false, description);
  }

  gauge(name: string, unit: string, attrs: Attrs = {}, description?: string): Level {
    return this.level(name, unit, attrs, true, description);
  }

  private level(name: string, unit: string, attrs: Attrs, gauge: boolean, description?: string): Level {
    const key = `${name}|${attrKey(attrs)}`;
    let l = this.levels.get(key);
    if (!l) {
      l = { level: new Level({ name, unit, attrs, description }), monotonic: false, gauge };
      this.levels.set(key, l);
    }
    return l.level;
  }

  histogram(name: string, unit: string, bounds: number[], attrs: Attrs = {}, description?: string): Histogram {
    const key = `${name}|${attrKey(attrs)}`;
    let h = this.histograms.get(key);
    if (!h) {
      h = new Histogram({ name, unit, attrs, description }, bounds);
      this.histograms.set(key, h);
    }
    return h;
  }

  /** Counter reset: a new process start. Instruments stay registered; values restart from zero. */
  reset(startMs: number): void {
    this.startMs = startMs;
    for (const c of this.counters.values()) c.value = 0;
    for (const l of this.levels.values()) l.level.value = undefined;
    for (const h of this.histograms.values()) {
      h.counts.fill(0);
      h.sum = 0;
      h.count = 0;
      h.min = undefined;
      h.max = undefined;
      h.exemplar = undefined;
    }
  }

  /** Snapshot every instrument at timeMs (cumulative). Pending exemplars are attached and cleared. */
  collect(timeMs: number): MetricPoint[] {
    const out: MetricPoint[] = [];
    const base = { resource: this.resource, timeMs, startMs: this.startMs };
    for (const c of this.counters.values()) {
      out.push({ ...base, name: c.meta.name, unit: c.meta.unit, description: c.meta.description, kind: 'sum', monotonic: true, attrs: c.meta.attrs, value: c.value });
    }
    for (const { level: l, gauge } of this.levels.values()) {
      if (l.value === undefined) continue;
      out.push(
        gauge
          ? { ...base, name: l.meta.name, unit: l.meta.unit, description: l.meta.description, kind: 'gauge', attrs: l.meta.attrs, value: l.value }
          : { ...base, name: l.meta.name, unit: l.meta.unit, description: l.meta.description, kind: 'sum', monotonic: false, attrs: l.meta.attrs, value: l.value },
      );
    }
    for (const h of this.histograms.values()) {
      out.push({
        ...base,
        name: h.meta.name,
        unit: h.meta.unit,
        description: h.meta.description,
        kind: 'histogram',
        attrs: h.meta.attrs,
        hist: { bounds: h.bounds, counts: [...h.counts], sum: h.sum, count: h.count, min: h.min, max: h.max, exemplars: h.exemplar ? [h.exemplar] : undefined },
      });
      h.exemplar = undefined;
    }
    return out;
  }
}
