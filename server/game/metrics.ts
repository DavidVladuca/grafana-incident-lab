// The game's side of the telemetry stores: instant queries to Prometheus, and counting queries to Loki, used to
// follow a repair and judge the shop.

export interface Metrics {
  /**
   * The value of a query that yields at most one series, now or at a past moment; null when it yields none. Rejects
   * when it cannot be asked.
   */
  query(expr: string, atMs?: number): Promise<number | null>;
}

/** One series of an instant query's answer. */
export interface Series {
  labels: Record<string, string>;
  value: number;
}

export interface RouteMetrics {
  /** Every series of a query, now or at a past moment. Rejects when it cannot be asked. */
  series(expr: string, atMs?: number): Promise<Series[]>;
}

const TIMEOUT_MS = 4_000;

/** An instant query against a Prometheus-style API; both stores answer in the same shape. */
function instantQueries(name: string, url: string, timeParam: (atMs: number) => string): Metrics & RouteMetrics {
  async function series(expr: string, atMs?: number): Promise<Series[]> {
    const time = atMs === undefined ? '' : `&time=${timeParam(atMs)}`;
    const res = await fetch(`${url}?query=${encodeURIComponent(expr)}${time}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${name} answered ${res.status} to ${expr}`);
    const body = (await res.json()) as { data: { result: { metric?: Record<string, string>; value: [number, string] }[] } };
    // NaN (a quantile of nothing) is no value.
    return body.data.result.map((r) => ({ labels: r.metric ?? {}, value: Number(r.value[1]) })).filter((r) => Number.isFinite(r.value));
  }
  return {
    series,
    async query(expr, atMs) {
      return (await series(expr, atMs))[0]?.value ?? null;
    },
  };
}

export const prometheus = (baseUrl: string): Metrics & RouteMetrics => instantQueries('Prometheus', `${baseUrl}/api/v1/query`, (atMs) => String(atMs / 1000));

/** LogQL metric queries, such as counting events. Loki takes the time in nanoseconds. */
export const loki = (baseUrl: string): Metrics => instantQueries('Loki', `${baseUrl}/loki/api/v1/query`, (atMs) => `${atMs}000000`);
