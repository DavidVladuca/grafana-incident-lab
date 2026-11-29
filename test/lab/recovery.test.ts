// When an incident counts as recovered: each condition just before and just after it holds.

import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PATH, readDesign, repair } from '../../server/game/path.ts';
import { recoveryOf } from '../../server/game/recovery.ts';

const design = readDesign(fileURLToPath(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url)));

/** Per incident: for each condition, a part of its query, the last value that does not hold and the first that does. */
const EDGES: Record<string, [query: string, fails: number, holds: number][]> = {
  'incident-01': [
    ['http_server_request_duration_seconds_count', 0.999, 0.9995],
    ['k8s_container_restarts', 1, 0],
  ],
  'incident-02': [
    ['db_client_connection_pending_requests', 3, 2],
    ['histogram_quantile', 0.4, 0.39],
    ['postgresql_sequential_scans_total', 1, 0.99],
  ],
  'incident-03': [
    ['status_code=~"5.."', 0.01, 0.0099],
    ['idle_in_transaction', 3, 2],
  ],
};

describe.each(PATH.map((step) => [step.incidentId, step] as const))('recovery of %s', (incidentId, step) => {
  const recovery = recoveryOf(incidentId, 'r-test', repair(design, step, 'A').state);
  const edges = EDGES[incidentId];

  /** Assesses with every condition holding, except for the values given by query part. */
  const assess = (except: Record<string, number | null> = {}) =>
    recovery.assess({
      async query(expr) {
        const [part, , holds] = edges.find(([part]) => expr.includes(part))!;
        return part in except ? except[part] : holds;
      },
    });

  it('has recovered when every condition holds', async () => {
    expect(await assess()).toEqual({ recovered: true, unsettled: [] });
    expect(recovery.proof).toHaveLength(edges.length);
  });

  it.each(edges)('has not while %s is %s', async (part, fails) => {
    const result = await assess({ [part]: fails });
    expect(result.recovered).toBe(false);
    expect(result.unsettled).toHaveLength(1);
  });

  it('does not count a condition without data', async () => {
    for (const [part] of edges) expect((await assess({ [part]: null })).recovered, part).toBe(false);
  });

  it('asks only about the current run, over the last 30 seconds', async () => {
    const queries: string[] = [];
    await recovery.assess({ query: async (expr) => (queries.push(expr), 0) });
    expect(queries).toHaveLength(edges.length);
    for (const q of queries) {
      expect(q).toContain('lab_run_id="r-test"');
      expect(q).toMatch(/\[30s(:5s)?\]/);
    }
  });
});

it('asks incident 1 about the version the repair rolls out', async () => {
  const queries: string[] = [];
  await recoveryOf('incident-01', 'r-test', repair(design, PATH[0], 'A').state).assess({ query: async (expr) => (queries.push(expr), 0) });
  for (const q of queries) expect(q).toContain('service_version="2026.11.3"');
});
