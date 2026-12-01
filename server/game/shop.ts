// How the shop's requests fare right now, per endpoint, read from the same metrics Grafana shows. The lab's fake shop
// copies it, so it fails and lags the way the telemetry says. It says nothing the player cannot read in Grafana.
import type { RouteHealth, ShopReading, ShopRoute } from '../../src/game/session.ts';
import { ROUTE_PATH } from '../sim/model/request.ts';
import type { RouteMetrics, Series } from './metrics.ts';

/** Short, so that the shop changes soon after the system does. */
export const SHOP_WINDOW_SEC = 30;

export const SHOP_ROUTES = Object.keys(ROUTE_PATH) as ShopRoute[];

export function shopQueries(runId: string) {
  const W = `${SHOP_WINDOW_SEC}s`;
  const api = `job="wintergear/shop-api",lab_run_id="${runId}"`;
  const quantile = (q: number) =>
    `histogram_quantile(${q}, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{${api}}[${W}])))`;
  return {
    /** Requests per second by endpoint and response status. */
    responses: `sum by (http_route, http_response_status_code) (rate(http_server_request_duration_seconds_count{${api}}[${W}]))`,
    p50: quantile(0.5),
    p95: quantile(0.95),
  };
}

/** An endpoint nobody asked for in the window has no reading. */
function routeOf(path: string, responses: Series[], p50: Series[], p95: Series[]): RouteHealth | null {
  const mine = (rows: Series[]) => rows.filter((r) => r.labels.http_route === path);
  let total = 0;
  let failed = 0;
  let rejected = 0;
  for (const { labels, value } of mine(responses)) {
    total += value;
    // A declined card (402) is the shop working; a rate limit is told apart from a failure.
    if (labels.http_response_status_code?.startsWith('5')) failed += value;
    else if (labels.http_response_status_code === '429') rejected += value;
  }
  if (!(total > 0)) return null;
  const seconds = (rows: Series[]) => mine(rows)[0]?.value ?? 0;
  return { failed: failed / total, rejected: rejected / total, p50Sec: seconds(p50), p95Sec: seconds(p95) };
}

/** Rejects when the metrics cannot be read. */
export async function readShop(metrics: RouteMetrics, runId: string, atMs?: number): Promise<ShopReading> {
  const q = shopQueries(runId);
  const [responses, p50, p95] = await Promise.all([metrics.series(q.responses, atMs), metrics.series(q.p50, atMs), metrics.series(q.p95, atMs)]);
  return Object.fromEntries(SHOP_ROUTES.map((route) => [route, routeOf(ROUTE_PATH[route].route, responses, p50, p95)])) as ShopReading;
}
