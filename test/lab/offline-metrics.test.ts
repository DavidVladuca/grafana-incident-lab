// The offline store answers the game's queries as Prometheus would: it reads every one of them, and computes the
// functions they use on data whose answers are known.

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { effectChecks } from '../../server/game/effects.ts';
import { healthQueries } from '../../server/game/health.ts';
import { ACTIONS, readDesign } from '../../server/game/path.ts';
import { shopQueries } from '../../server/game/shop.ts';
import type { MetricPoint } from '../../server/sim/emit/types.ts';
import { OfflineStore, parse } from './offline-metrics.ts';

const design = readDesign(fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url)));

const point = (name: string, timeMs: number, value: Partial<MetricPoint>, attrs: MetricPoint['attrs'] = {}, instance = 'pod-1'): MetricPoint => ({
  resource: { service: 'shop-api', version: '2026.11.3', instance },
  name,
  unit: '',
  kind: value.hist ? 'histogram' : 'sum',
  attrs,
  timeMs,
  startMs: 0,
  ...value,
});

describe('the offline store', () => {
  it('can read every query the game asks', () => {
    for (const query of [...Object.values(healthQueries('r')), ...Object.values(shopQueries('r'))]) expect(() => parse(query), query).not.toThrow();
    for (const [from, node] of Object.entries(design.nodes)) {
      for (const [i, choice] of (node.choices ?? []).entries()) {
        const change = { runId: 'r', prev: design.designMeta.states[from], next: design.designMeta.states[choice.target], appliedAtMs: 0 };
        for (const c of effectChecks(change, 60_000)) if (c.from === 'metrics') expect(() => parse(c.query), `${from} ${ACTIONS[i]}: ${c.query}`).not.toThrow();
      }
    }
  });

  /** A pod that answers 10 requests every 5 s, one in five with a server error, all in the 0.1 to 0.2 s bucket. */
  function filled() {
    const store = new OfflineStore();
    store.begin('r-1');
    for (let i = 0; i <= 12; i++) {
      const ok = { count: 8 * i, sum: 0, bounds: [0.1, 0.2], counts: [0, 8 * i, 0] };
      const failed = { count: 2 * i, sum: 0, bounds: [0.1, 0.2], counts: [0, 2 * i, 0] };
      store.metrics([
        point('http.server.request.duration', i * 5000, { hist: ok }, { 'http.route': '/api/checkout', 'http.response.status_code': 200 }),
        point('http.server.request.duration', i * 5000, { hist: failed }, { 'http.route': '/api/checkout', 'http.response.status_code': 503, 'error.type': 'pool_timeout' }),
        point('k8s.deployment.available', i * 5000, { value: i < 6 ? 1 : 2 }),
      ]);
    }
    return store.prometheus(() => 60_000);
  }
  const api = 'job="wintergear/shop-api",lab_run_id="r-1"';

  it('computes rates, shares and quantiles', async () => {
    const metrics = filled();
    const total = `sum(rate(http_server_request_duration_seconds_count{${api}}[60s]))`;
    expect(await metrics.query(total)).toBeCloseTo(2);
    expect(await metrics.query(`sum(rate(http_server_request_duration_seconds_count{${api},http_response_status_code=~"5.."}[60s])) / ${total}`)).toBeCloseTo(0.2);
    expect(await metrics.query(`histogram_quantile(0.5, sum by (le) (rate(http_server_request_duration_seconds_bucket{${api}}[60s])))`)).toBeCloseTo(0.15);
    const bySatus = await metrics.series(`sum by (http_response_status_code) (rate(http_server_request_duration_seconds_count{${api}}[60s]))`);
    expect(bySatus.map((s) => [s.labels.http_response_status_code, +s.value.toFixed(2)])).toEqual([['200', 1.6], ['503', 0.4]]);
  });

  it('has nothing to say where there is nothing, unless the query asks for zero', async () => {
    const metrics = filled();
    const none = `sum(rate(http_server_request_duration_seconds_count{${api},http_response_status_code="429"}[60s]))`;
    expect(await metrics.query(none)).toBeNull();
    expect(await metrics.query(`${none} or vector(0)`)).toBe(0);
    expect(await metrics.query(`sum(rate(http_server_request_duration_seconds_count{job="wintergear/shop-api",lab_run_id="r-2"}[60s]))`)).toBeNull();
  });

  it('looks back over windows and subqueries', async () => {
    const metrics = filled();
    const pods = `k8s_deployment_available{${api}}`;
    expect(await metrics.query(`min_over_time(max(${pods})[60s:5s])`)).toBe(1);
    expect(await metrics.query(`min(last_over_time(${pods}[15s]) == bool 2)`)).toBe(1);
    expect(await metrics.query(`sum(max_over_time(${pods}[60s]) - min_over_time(${pods}[60s])) or vector(0)`)).toBe(1);
    expect(await metrics.query(`max_over_time(sum(${pods})[10s:5s])`)).toBe(2);
  });

  it('refuses what it does not know', async () => {
    const metrics = filled();
    await expect(metrics.query(`sum(rate(process_cpu_seconds_total{${api}}[60s]))`)).rejects.toThrow(/keeps no/);
    await expect(metrics.query(`sum(irate(http_server_request_duration_seconds_count{${api}}[60s]))`)).rejects.toThrow();
    await expect(store().query('sum(count_over_time({service_name="shop-api"} [60s]))')).rejects.toThrow(/cannot answer/);
    function store() {
      return new OfflineStore().loki(() => 0);
    }
  });
});
