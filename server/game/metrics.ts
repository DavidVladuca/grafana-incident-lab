// The game's side of Prometheus: instant queries, used to judge whether an incident has recovered.

export interface Metrics {
  /**
   * The value of a query that yields at most one series, now or at a past moment; null when it yields none. Rejects
   * when it cannot be asked.
   */
  query(expr: string, atMs?: number): Promise<number | null>;
}

const TIMEOUT_MS = 4_000;

export function prometheus(baseUrl: string): Metrics {
  return {
    async query(expr, atMs) {
      const time = atMs === undefined ? '' : `&time=${atMs / 1000}`;
      const res = await fetch(`${baseUrl}/api/v1/query?query=${encodeURIComponent(expr)}${time}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) throw new Error(`Prometheus answered ${res.status} to ${expr}`);
      const body = (await res.json()) as { data: { result: { value: [number, string] }[] } };
      const value = Number(body.data.result[0]?.value[1]);
      return Number.isFinite(value) ? value : null;
    },
  };
}
