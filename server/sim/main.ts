// THROWAWAY (item 2): sends one gauge, one span and one log to prove the pipe end to end.
// Replaced by the real entry point in item 3.

import { Exporter } from './emit/exporter.ts';
import { DEFAULT_CONTEXT } from './emit/otlp.ts';
import { MetricRegistry } from './emit/registry.ts';
import type { ResourceDesc } from './emit/types.ts';
import { IdGen } from './util/ids.ts';
import { Rng } from './util/rng.ts';

const endpoint = process.env.OTLP_ENDPOINT ?? 'http://127.0.0.1:4318';
const runId = `pipe-${Date.now()}`;
const resource: ResourceDesc = { service: 'shop-api', version: '2026.10.4', instance: 'shop-api-pipecheck-x1abc' };
const exporter = new Exporter({ endpoint, context: () => ({ runId, ...DEFAULT_CONTEXT }) });
const ids = new IdGen(new Rng(runId));
const now = Date.now();
const traceId = ids.traceId();
const spanId = ids.spanId();

const reg = new MetricRegistry(resource, now - 60_000);
reg.gauge('v8js.memory.heap.used', 'By').set(150 * 1024 * 1024);
exporter.metrics(reg.collect(now));
exporter.spans([{ resource, traceId, spanId, name: 'GET /api/products', kind: 'server', startMs: now - 40, endMs: now, attrs: { 'http.request.method': 'GET', 'http.route': '/api/products', 'http.response.status_code': 200 } }]);
exporter.logs([{ resource, timeMs: now, severity: 'INFO', body: 'GET /api/products 200 40ms', attrs: { 'http.route': '/api/products' }, traceId, spanId }]);
await exporter.flush();
console.log(JSON.stringify({ runId, traceId, stats: exporter.stats }));
process.exitCode = exporter.stats.lastError ? 1 : 0;
