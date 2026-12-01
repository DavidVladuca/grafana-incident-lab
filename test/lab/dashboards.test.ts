// Lint of the generated player dashboards (server/observability/grafana/dashboards/wintergear): every query is scoped
// to the run, uses the fixed data source UIDs and only catalogue metrics, nothing player-visible names a fault, a cause
// or an action, and no player dashboard links to an internal one. Run `npm run dashboards:build` after editing the script.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);
const dir = new URL('server/observability/grafana/dashboards/wintergear/', root);
const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
const dashboards = files.map((f) => ({ file: f, d: JSON.parse(readFileSync(new URL(f, dir), 'utf8')) as any }));

// ------------------------------------------------------------------------------------------ the metric catalogue
function expand(token: string): string[] {
  const brace = /^(.*)_\{([a-z,]+)\}$/.exec(token);
  if (brace) return brace[2]!.split(',').map((s) => `${brace[1]}_${s}`);
  if (token.endsWith('_*')) return ['bucket', 'sum', 'count'].map((s) => `${token.slice(0, -1)}${s}`);
  return [token];
}

/** Prometheus names from the "Prometheus name" column of every table in docs/telemetry-conventions.md, plus the deployment-level names. */
export function catalogueMetrics(): Set<string> {
  const lines = readFileSync(new URL('docs/telemetry-conventions.md', root), 'utf8').split(/\r?\n/);
  const names = new Set<string>();
  let col = -1;
  for (const line of lines) {
    if (!line.startsWith('|')) {
      col = -1;
      if (line.startsWith('From the `shop-api-deployment` instance')) for (const t of line.matchAll(/`((?:k8s_deployment|shop)_[a-z_]+)`/g)) names.add(t[1]!);
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    const header = cells.findIndex((c) => c === 'Prometheus name');
    if (header >= 0) {
      col = header;
      continue;
    }
    if (col < 0 || cells.every((c) => /^-+$/.test(c))) continue;
    for (const t of (cells[col] ?? '').matchAll(/`([^`]+)`/g)) for (const n of expand(t[1]!)) if (!n.includes('.')) names.add(n);
  }
  return names;
}
const catalogue = catalogueMetrics();

// ------------------------------------------------------------------------------------------ helpers
interface Target {
  expr?: string;
  query?: string;
  legendFormat?: string;
  datasource?: { type: string; uid: string };
}
interface Panel {
  id: number;
  type: string;
  title: string;
  description?: string;
  datasource?: { type: string; uid: string };
  targets?: Target[];
  panels?: Panel[];
  links?: unknown[];
}

function walk(panels: Panel[]): Panel[] {
  return panels.flatMap((p) => [p, ...(p.panels ? walk(p.panels) : [])]);
}
const DS = { prometheus: 'prometheus', loki: 'loki', tempo: 'tempo' } as const;

const NOT_METRICS = new Set(['sum', 'rate', 'histogram_quantile', 'max', 'min', 'avg', 'count', 'increase', 'irate', 'topk', 'clamp_min', 'clamp_max', 'abs', 'round', 'or', 'and', 'unless', 'vector']);

/** Every metric used in a PromQL expression with the selector that follows it (null when there is none). */
export function metricsIn(expr: string): { name: string; selector: string | null }[] {
  // Drop grouping clauses, range selectors and Grafana variables, which contain identifiers that are not metrics.
  const stripped = expr
    .replace(/\b(by|without|on|ignoring)\s*\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\$__[A-Za-z_]+/g, ' ');
  const found: { name: string; selector: string | null }[] = [];
  for (const m of stripped.matchAll(/(?<![A-Za-z0-9_:"])([A-Za-z_:][A-Za-z0-9_:]*)(\{[^}]*\})?/g)) {
    const name = m[1]!;
    if (NOT_METRICS.has(name)) continue;
    found.push({ name, selector: m[2] ?? null });
  }
  return found;
}

const FORBIDDEN = new RegExp(
  [
    // the step 2 giveaway list
    'new-leaky', 'new-safe', 'legacy', 'leak', 'defect', 'inject', 'synthetic', 'simulat', 'generator', 'telemetry-sim', '\\bfault', 'hidden', 'incident', 'scenario', 'root.?cause', '\\bfake\\b', '\\bmock\\b',
    // causes, symptoms of the answer, and actions
    'stampede', 'storm', 'convoy', 'n\\+1', 'missing', 'exhaust', 'saturat', 'bottleneck', 'culprit', 'regression', 'roll back', 'hotfix', 'ceiling', 'too many', 'misconfig', 'broken', 'internal', 'author',
  ].join('|'),
  'i',
);

describe('player dashboards', () => {
  it('exist: overview (home), shop-api, PostgreSQL and Kubernetes', () => {
    expect(dashboards.map((d) => d.d.uid).sort()).toEqual(['wg-kubernetes', 'wg-overview', 'wg-postgres', 'wg-shop-api']);
    expect(new Set(dashboards.map((d) => d.d.title)).size).toBe(4);
    const ini = readFileSync(new URL('server/observability/grafana/grafana.ini', root), 'utf8');
    expect(ini).toContain('default_home_dashboard_path = /var/lib/grafana/dashboards/wintergear/wg-overview.json');
  });

  it('the catalogue parsed from the conventions doc is complete enough to lint against', () => {
    for (const n of ['http_server_request_duration_seconds_bucket', 'db_client_connection_count', 'shop_orders_placed_total', 'postgresql_backends', 'k8s_deployment_desired', 'redis_memory_used_bytes', 'pgbouncer_clients', 'v8js_gc_duration_seconds_sum', 'system_cpu_utilization_ratio']) expect(catalogue.has(n), n).toBe(true);
    expect(catalogue.size).toBeGreaterThan(60);
  });

  it('the linter itself catches the mistakes it exists for', () => {
    expect(metricsIn('sum(rate(shop_orders_placed_total{lab_run_id="$run"}[1m]))')).toEqual([{ name: 'shop_orders_placed_total', selector: '{lab_run_id="$run"}' }]);
    expect(metricsIn('sum by (instance) (rate(made_up_metric_total[$__rate_interval]))')).toEqual([{ name: 'made_up_metric_total', selector: null }]);
    expect(catalogue.has('made_up_metric_total')).toBe(false);
    expect(metricsIn('histogram_quantile(0.5, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{a="b"}[1m])))').map((m) => m.name)).toEqual(['http_server_request_duration_seconds_bucket']);
    expect('leak in memory').toMatch(FORBIDDEN);
  });

  for (const { file, d } of dashboards) {
    describe(file, () => {
      const panels = walk(d.panels as Panel[]);
      const queried = panels.flatMap((p) => (p.targets ?? []).map((t) => ({ p, t })));

      it('has the settings every player dashboard shares', () => {
        expect(d.time).toEqual({ from: 'now-30m', to: 'now' });
        expect(d.refresh).toBe('10s');
        expect(d.editable).toBe(false);
        expect(d.tags).toContain('wintergear');
        // The run that is live, and the pin that narrows it to one run.
        expect(d.templating.list).toHaveLength(2);
        expect(d.templating.list[0]).toMatchObject({ name: 'pin', type: 'textbox', hide: 2, query: 'r-.*' });
        expect(d.templating.list[1]).toMatchObject({ name: 'run', hide: 2 });
        expect(d.templating.list[1].definition).toContain('lab_run_id=~"$pin"');
        expect(new Set(panels.map((p) => p.id)).size).toBe(panels.length);
        expect(panels.filter((p) => p.type !== 'row').length).toBeGreaterThan(2);
      });

      it('every query uses a known data source UID that matches its type', () => {
        expect(queried.length).toBeGreaterThan(2);
        for (const { p, t } of queried) {
          const ds = t.datasource ?? p.datasource;
          expect(ds, p.title).toBeTruthy();
          expect(Object.keys(DS), p.title).toContain(ds!.type);
          expect(ds!.uid, p.title).toBe(DS[ds!.type as keyof typeof DS]);
        }
      });

      it('every Prometheus query is scoped to the run and uses only catalogue metrics', () => {
        const prom = queried.filter(({ t, p }) => (t.datasource ?? p.datasource)!.type === 'prometheus');
        expect(prom.length).toBeGreaterThan(0);
        for (const { p, t } of prom) {
          const metrics = metricsIn(t.expr!);
          expect(metrics.length, `${p.title}: no metric found in ${t.expr}`).toBeGreaterThan(0);
          for (const m of metrics) {
            expect(catalogue.has(m.name), `${p.title}: "${m.name}" is not in the catalogue`).toBe(true);
            expect(m.selector, `${p.title}: ${m.name} has no selector in ${t.expr}`).not.toBeNull();
            expect(m.selector, `${p.title}: ${m.name} is not scoped to the run`).toContain('lab_run_id="$run"');
          }
        }
      });

      it('every Loki query filters on the run and every Tempo query on resource.lab.run_id', () => {
        for (const { p, t } of queried) {
          const type = (t.datasource ?? p.datasource)!.type;
          if (type === 'loki') {
            expect(t.expr, p.title).toMatch(/^\{service_name="[a-z0-9-]+"\} \| lab_run_id="\$run"/);
          }
          if (type === 'tempo') expect(t.query, p.title).toContain('resource.lab.run_id = "$run"');
        }
      });

      it('annotations are scoped to the run too', () => {
        for (const a of d.annotations.list.filter((x: any) => !x.builtIn)) {
          expect(a.datasource.uid).toBe('loki');
          expect(a.target.expr).toContain('| lab_run_id="$run"');
        }
      });

      it('nothing a player reads names a fault, a cause or an action', () => {
        const texts: string[] = [d.title, ...d.tags, ...d.links.map((l: any) => l.title), ...d.annotations.list.map((a: any) => a.name)];
        for (const p of panels) {
          texts.push(p.title, p.description ?? '');
          for (const t of p.targets ?? []) texts.push(t.legendFormat ?? '');
        }
        for (const text of texts) expect(text, `forbidden word in "${text}"`).not.toMatch(FORBIDDEN);
      });

      it('links only to other player dashboards', () => {
        expect(d.links.length).toBeGreaterThan(0);
        for (const l of d.links) {
          expect(l.type).toBe('dashboards');
          expect(l.tags).toEqual(['wintergear']);
          expect(l.includeVars).toBe(true);
        }
        expect(JSON.stringify(d)).not.toMatch(/\/d\/(simulator|stack-health)/i);
        for (const p of panels) expect(JSON.stringify(p.links ?? [])).not.toMatch(/internal|simulator|stack-health/i);
      });
    });
  }
});

describe('the committed dashboards are what the script generates', () => {
  it('npm run dashboards:build changes nothing', () => {
    const read = () => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.stringify(JSON.parse(readFileSync(new URL(f, dir), 'utf8'))));
    const before = read();
    execFileSync(process.execPath, [fileURLToPath(new URL('server/scripts/build-player-dashboards.mjs', root))], { stdio: 'pipe' });
    expect(read()).toEqual(before);
  });
});
