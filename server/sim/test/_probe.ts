import { readFileSync } from 'node:fs';
import { makeHarness, histDelta, quantile, counterDelta, lastValues, logsOf, spansOf } from './helpers.ts';
import { INITIAL_STATE, type SystemState, type PresetName } from '../../../src/sim/contract.ts';

const design = JSON.parse(readFileSync(new URL('../../../grafana_incident_tree_v2.json', import.meta.url), 'utf8'));
const S: Record<string, SystemState> = design.designMeta.states;
const preset: Record<string, PresetName> = { 'n-root': 'incident-1', 'n-A': 'incident-2', 'n-B': 'incident-2', 'n-C': 'incident-2', 'n-D': 'incident-2', 'n-AA': 'incident-3' };
const ids = process.argv.slice(2);
for (const id of ids.length ? ids : ['legacy-baseline']) {
  const t = Date.now();
  const state = id === 'legacy-baseline' ? { ...INITIAL_STATE, release: 'legacy' as const, memoryLeak: false } : S[id]!;
  const h = makeHarness({ state, scenario: id === 'legacy-baseline' ? 'baseline' : preset[id] ?? 'incident-3' });
  await h.run(Number(process.env.MINS ?? (id === 'n-root' ? 4 : 6)));
  const to = h.now();
  const from = to - 120_000;
  const total = histDelta(h.sink, { name: 'http.server.request.duration' }, from, to);
  const co = histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.route': '/api/checkout' } }, from, to);
  const errs = ['500', '502', '503', '504', '429'].reduce((s, c) => s + histDelta(h.sink, { name: 'http.server.request.duration', attrs: { 'http.response.status_code': Number(c) } }, from, to).count, 0);
  console.log(`\n== ${id} (${((Date.now() - t) / 1000).toFixed(1)}s wall)  rps≈${(total.count / 120).toFixed(0)} err=${((errs / total.count) * 100).toFixed(2)}%  p50/p95/p99 all=${quantile(total, 0.5)}/${quantile(total, 0.95)}/${quantile(total, 0.99)} checkout p50/p95=${quantile(co, 0.5)}/${quantile(co, 0.95)} n=${co.count}`);
  for (const r of ['/api/products','/api/products/{id}/availability','/api/cart','/api/checkout']) { const hh=histDelta(h.sink,{name:'http.server.request.duration',attrs:{'http.route':r}},from,to); const e=['500','502','503','504','429'].reduce((s,c)=>s+histDelta(h.sink,{name:'http.server.request.duration',attrs:{'http.route':r,'http.response.status_code':Number(c)}},from,to).count,0); console.log('  ',r.padEnd(34),'n',String(hh.count).padStart(6),'p50',quantile(hh,.5).toFixed(3),'p95',quantile(hh,.95).toFixed(3),'err',(e/hh.count*100).toFixed(1)+'%'); }
  const st = h.engine.status().runtime;
  console.log('db', JSON.stringify(st.db), 'pods', JSON.stringify(st.pods.map((p) => [p.phase, p.restarts, p.heapMiB, p.poolQueue])));
  console.log('pool used', lastValues(h.sink, { name: 'db.client.connection.count', attrs: { 'db.client.connection.state': 'used' } }, to), 'pending', lastValues(h.sink, { name: 'db.client.connection.pending_requests' }, to));
  console.log('pg backends', lastValues(h.sink, { name: 'postgresql.backends' }, to), 'idle_in_tx', lastValues(h.sink, { name: 'postgresql.activity.count', attrs: { 'postgresql.state': 'idle_in_transaction' } }, to), 'lock waits', lastValues(h.sink, { name: 'postgresql.lock.waits' }, to), 'cpu', lastValues(h.sink, { name: 'system.cpu.utilization' }, to));
  console.log('seq/idx scans per s', counterDelta(h.sink, { name: 'postgresql.sequential_scans' }, from, to) / 120, counterDelta(h.sink, { name: 'postgresql.index.scans' }, from, to) / 120, 'stmt timeouts', counterDelta(h.sink, { name: 'postgresql.statement.timeouts' }, from, to));
  const errTypes = new Map<string, number>();
  for (const s of spansOf(h.sink).filter((s) => s.kind === 'server' && s.error)) errTypes.set(String(s.attrs['error.type']), (errTypes.get(String(s.attrs['error.type'])) ?? 0) + 1);
  console.log('traces', spansOf(h.sink).filter((s) => s.kind === 'server').length, 'error types in traces', JSON.stringify([...errTypes]), 'logs', h.sink.logRecords.length, 'pg logs', logsOf(h.sink, 'postgres').length);
}
