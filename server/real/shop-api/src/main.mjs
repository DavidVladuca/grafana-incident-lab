// shop-api: the WinterGear storefront API. Real code with real behaviour: the release baked into the image decides how availability
// is queried (N+1, batched, or one query on reservations) and whether handled requests leave debug objects behind (the leak).
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import v8 from 'node:v8';
import { monitorEventLoopDelay, PerformanceObserver, constants as perfConstants } from 'node:perf_hooks';
import pg from 'pg';
import { DB_BOUNDS, HTTP_BOUNDS, SpanKind, SpanStatusCode, context, makeLogger, recordWithExemplar, setupTelemetry, trace } from './telemetry.mjs';

const build = JSON.parse(readFileSync(new URL('../build.json', import.meta.url), 'utf8'));
const RELEASE = build.release; // never leaves this process: telemetry only carries the display version
const instance = process.env.HOSTNAME ?? 'shop-api-local';
const tel = setupTelemetry({ endpoint: process.env.OTLP_ENDPOINT ?? 'http://otel-agent.lab-system:4318', version: build.version, instance });
const { meter, tracer } = tel;
const log = makeLogger(tel.logger);

// ------------------------------------------------------------------------------------------------ configuration (a mounted ConfigMap)
const CONFIG_PATH = process.env.CONFIG_PATH ?? '/etc/shop/config.json';
const config = { poolPerReplica: 20, sqlTimeoutSec: 2, dbHost: 'postgres', paymentBaseUrl: 'http://payments-primary.example' };
let configRevision = '';
function loadConfig() {
  try {
    if (!existsSync(CONFIG_PATH)) return;
    const text = readFileSync(CONFIG_PATH, 'utf8');
    if (text === configRevision) return;
    configRevision = text;
    Object.assign(config, JSON.parse(text));
    if (pool) pool.options.max = config.poolPerReplica;
    log('INFO', `configuration reloaded (pool ${config.poolPerReplica}, statement timeout ${config.sqlTimeoutSec}s)`);
  } catch (e) {
    log('WARN', `could not read configuration: ${e.message}`);
  }
}
loadConfig();
setInterval(loadConfig, 5000).unref();

// ------------------------------------------------------------------------------------------------ instruments
const httpDuration = meter.createHistogram('http.server.request.duration', { unit: 's', advice: { explicitBucketBoundaries: HTTP_BOUNDS } });
const activeRequests = meter.createUpDownCounter('http.server.active_requests', { unit: '{request}' });
const gcDuration = meter.createHistogram('v8js.gc.duration', { unit: 's' });
const heapUsed = meter.createObservableGauge('v8js.memory.heap.used', { unit: 'By' });
const heapLimit = meter.createObservableGauge('v8js.memory.heap.limit', { unit: 'By' });
const loopDelay = meter.createObservableGauge('nodejs.eventloop.delay.p99', { unit: 's' });
const poolCount = meter.createObservableUpDownCounter('db.client.connection.count', { unit: '{connection}' });
const poolMax = meter.createObservableUpDownCounter('db.client.connection.max', { unit: '{connection}' });
const poolPending = meter.createObservableUpDownCounter('db.client.connection.pending_requests', { unit: '{request}' });
const poolWait = meter.createHistogram('db.client.connection.wait_time', { unit: 's', advice: { explicitBucketBoundaries: DB_BOUNDS } });
const poolTimeouts = meter.createCounter('db.client.connection.timeouts', { unit: '{timeout}' });
const dbDuration = meter.createHistogram('db.client.operation.duration', { unit: 's', advice: { explicitBucketBoundaries: DB_BOUNDS } });
const queriesPerRequest = meter.createHistogram('shop.db.queries_per_request', { unit: '{query}', advice: { explicitBucketBoundaries: [1, 2, 3, 4, 5, 7, 10, 15, 20] } });
const clientDuration = meter.createHistogram('http.client.request.duration', { unit: 's', advice: { explicitBucketBoundaries: HTTP_BOUNDS } });
const paymentAttempts = meter.createCounter('shop.payment.attempts', { unit: '{attempt}' });
const ordersPlaced = meter.createCounter('shop.orders.placed', { unit: '{order}' });

// ------------------------------------------------------------------------------------------------ runtime metrics (from V8 and Node, not estimated)
heapUsed.addCallback((o) => o.observe(v8.getHeapStatistics().used_heap_size));
heapLimit.addCallback((o) => o.observe(v8.getHeapStatistics().heap_size_limit));
const delay = monitorEventLoopDelay({ resolution: 10 });
delay.enable();
loopDelay.addCallback((o) => {
  o.observe(delay.percentile(99) / 1e9);
  delay.reset();
});
new PerformanceObserver((list) => {
  for (const e of list.getEntries()) {
    const kind = e.detail?.kind;
    const type = kind === perfConstants.NODE_PERFORMANCE_GC_MINOR ? 'minor' : 'major';
    gcDuration.record(e.duration / 1000, { 'v8js.gc.type': type });
    if (type === 'major' && e.duration > 200) {
      const s = v8.getHeapStatistics();
      log('WARN', `GC pressure: major collection took ${Math.round(e.duration)}ms (heap used ${Math.round(s.used_heap_size / 1048576)}MiB of ${Math.round(s.heap_size_limit / 1048576)}MiB limit)`);
    }
  }
}).observe({ entryTypes: ['gc'] });

// ------------------------------------------------------------------------------------------------ database
let pool = null;
const POOL_NAME = { 'db.client.connection.pool.name': 'main' };
function createPool() {
  pool = new pg.Pool({
    host: config.dbHost,
    user: 'shop',
    password: 'shop',
    database: 'shop',
    max: config.poolPerReplica,
    connectionTimeoutMillis: 2000, // a request waits at most this long for a connection
    idleTimeoutMillis: 60000,
  });
  pool.on('connect', (c) => c.query(`SET statement_timeout = ${Math.round(config.sqlTimeoutSec * 1000)}`).catch(() => {}));
  pool.on('error', (e) => log('ERROR', `Unexpected error on idle connection: ${e.message}`));
  poolCount.addCallback((o) => {
    o.observe(pool.totalCount - pool.idleCount, { ...POOL_NAME, 'db.client.connection.state': 'used' });
    o.observe(pool.idleCount, { ...POOL_NAME, 'db.client.connection.state': 'idle' });
  });
  poolMax.addCallback((o) => o.observe(pool.options.max, POOL_NAME));
  poolPending.addCallback((o) => o.observe(pool.waitingCount, POOL_NAME));
}
createPool();

/** Map a failure to the catalogue's low-cardinality error.type. */
function errorType(e) {
  if (e.errorType) return e.errorType;
  if (e.code === '57014') return 'statement_timeout';
  if (e.code === '53300') return 'too_many_clients';
  if (/timeout exceeded when trying to connect/.test(e.message)) return 'pool_timeout';
  if (/Connection terminated|ECONNRESET|ECONNREFUSED|terminating connection/.test(e.message)) return 'db_connection_lost';
  return 'db_unavailable';
}
class RequestError extends Error {
  constructor(message, status, errorType) {
    super(message);
    this.status = status;
    this.errorType = errorType;
  }
}

async function acquire(ctx) {
  const span = tracer.startSpan('pool.acquire', { kind: SpanKind.INTERNAL }, ctx.otel);
  const started = performance.now();
  try {
    const client = await pool.connect();
    poolWait.record((performance.now() - started) / 1000, POOL_NAME, ctx.otel);
    span.end();
    return client;
  } catch (e) {
    const type = errorType(e);
    poolWait.record((performance.now() - started) / 1000, POOL_NAME, ctx.otel);
    if (type === 'pool_timeout') {
      poolTimeouts.add(1, POOL_NAME);
      log('ERROR', 'Timed out acquiring connection from pool after 2000ms');
    } else if (type === 'too_many_clients') log('ERROR', `Failed to open database connection: ${e.message}`);
    span.setAttribute('error.type', type);
    span.setStatus({ code: SpanStatusCode.ERROR, message: type });
    span.end();
    throw Object.assign(new RequestError(e.message, 503, type), { errorType: type });
  }
}

/** One statement: a client span "SELECT reservations", the operation histogram, and a count for queries_per_request. */
async function query(ctx, client, op, table, text, params) {
  const attrs = { 'db.system.name': 'postgresql', 'db.operation.name': op, ...(table ? { 'db.collection.name': table } : {}) };
  const span = tracer.startSpan(table ? `${op} ${table}` : op, { kind: SpanKind.CLIENT, attributes: { ...attrs, 'db.namespace': 'shop' } }, ctx.otel);
  const started = performance.now();
  ctx.queries++;
  try {
    const r = await client.query(text, params);
    dbDuration.record((performance.now() - started) / 1000, attrs, trace.setSpan(ctx.otel, span));
    span.end();
    return r;
  } catch (e) {
    const type = errorType(e);
    dbDuration.record((performance.now() - started) / 1000, { ...attrs, 'error.type': type });
    span.setAttribute('error.type', type);
    span.setStatus({ code: SpanStatusCode.ERROR, message: e.message });
    span.end();
    if (type === 'statement_timeout') log('ERROR', `Query failed: canceling statement due to statement timeout (${op} ${table})`);
    throw Object.assign(new RequestError(e.message, 503, type), { errorType: type });
  }
}

async function inSpan(ctx, name, fn) {
  const span = tracer.startSpan(name, { kind: SpanKind.INTERNAL }, ctx.otel);
  const child = { ...ctx, otel: trace.setSpan(ctx.otel, span) };
  child.queries = 0;
  try {
    return await fn(child);
  } catch (e) {
    span.setAttribute('error.type', errorType(e));
    span.setStatus({ code: SpanStatusCode.ERROR, message: e.message });
    throw e;
  } finally {
    ctx.queries += child.queries;
    span.end();
  }
}

// ------------------------------------------------------------------------------------------------ the leak
// The new release keeps a debug record of every handled request in a module-level list and never releases it.
const retained = [];
function retainDebugRecord(route) {
  retained.push({ route, at: Date.now(), trace: randomBytes(3250).toString('hex'), headers: { 'x-debug': randomBytes(16).toString('hex') } });
}
const LEAKY = RELEASE === 'new-leaky';

// ------------------------------------------------------------------------------------------------ catalogue in memory (85% of listings are served from here)
const SKUS = 5000;
const randomSku = () => (Math.random() < 0.3 ? 1 + Math.floor(Math.random() * 40) : 1 + Math.floor(Math.random() * SKUS));
const catalogJson = JSON.stringify(Array.from({ length: 24 }, (_, i) => ({ id: i + 1, name: `Item ${i + 1}`, price: 49 + i })));

// ------------------------------------------------------------------------------------------------ handlers
async function listProducts(ctx) {
  if (Math.random() < 0.85) return { status: 200, body: catalogJson };
  const client = await acquire(ctx);
  try {
    const r = await query(ctx, client, 'SELECT', 'products', 'SELECT id, name, price FROM products ORDER BY id LIMIT 24', []);
    return { status: 200, body: JSON.stringify(r.rows) };
  } finally {
    client.release();
  }
}

async function availability(ctx) {
  const client = await acquire(ctx);
  try {
    return await inSpan(ctx, 'db.availability_check', async (c) => {
      if (RELEASE === 'legacy') {
        const n = 3 + Math.floor(Math.random() * 13); // one query per cart item
        let quantity = 0;
        for (let i = 0; i < n; i++) {
          const r = await query(c, client, 'SELECT', 'inventory', 'SELECT quantity, reserved FROM inventory WHERE sku = $1', [randomSku()]);
          quantity += r.rows[0]?.quantity ?? 0;
        }
        return { status: 200, body: JSON.stringify({ quantity }) };
      }
      if (RELEASE === 'legacy-patched') {
        const skus = Array.from({ length: 3 + Math.floor(Math.random() * 13) }, randomSku);
        const r = await query(c, client, 'SELECT', 'inventory', 'SELECT sku, quantity, reserved FROM inventory WHERE sku = ANY($1)', [skus]);
        return { status: 200, body: JSON.stringify({ items: r.rows.length }) };
      }
      const r = await query(c, client, 'SELECT', 'reservations', "SELECT count(*)::int AS held FROM reservations WHERE sku = $1 AND status = 'held'", [randomSku()]);
      return { status: 200, body: JSON.stringify({ held: r.rows[0].held }) };
    });
  } finally {
    client.release();
  }
}

async function addToCart(ctx) {
  const client = await acquire(ctx);
  try {
    await query(ctx, client, 'INSERT', 'cart_items', 'INSERT INTO cart_items (cart, sku, quantity) VALUES ($1, $2, 1)', [randomBytes(6).toString('hex'), randomSku()]);
    return { status: 200, body: '{"ok":true}' };
  } finally {
    client.release();
  }
}

/** Calls the payment provider. The call is a client span and counts as one attempt with its outcome. */
async function authorizePayment(ctx, amount) {
  const url = new URL('/authorize', config.paymentBaseUrl);
  const server = url.hostname;
  const span = tracer.startSpan('POST', { kind: SpanKind.CLIENT, attributes: { 'http.request.method': 'POST', 'server.address': server, 'url.full': url.href } }, ctx.otel);
  const started = performance.now();
  let status = 0;
  let outcome = 'unknown';
  let errType;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ amount }), signal: AbortSignal.timeout(30000) });
    status = res.status;
    await res.arrayBuffer();
    outcome = status < 300 ? 'authorized' : status === 402 ? 'declined' : 'failed';
    if (status >= 500) errType = 'payment_error';
  } catch (e) {
    outcome = e.name === 'TimeoutError' ? 'timeout' : 'failed';
    errType = outcome === 'timeout' ? 'payment_timeout' : 'payment_error';
  }
  const seconds = (performance.now() - started) / 1000;
  const attrs = { 'http.request.method': 'POST', 'server.address': server, ...(status ? { 'http.response.status_code': status } : {}), ...(errType ? { 'error.type': errType } : {}) };
  clientDuration.record(seconds, attrs, trace.setSpan(ctx.otel, span));
  paymentAttempts.add(1, { outcome, 'server.address': server });
  if (status) span.setAttribute('http.response.status_code', status);
  if (errType) {
    span.setAttribute('error.type', errType);
    span.setStatus({ code: SpanStatusCode.ERROR, message: errType });
    log('ERROR', `provider returned ${status || 'no response'} for ${server}`);
  }
  span.end();
  if (errType) throw new RequestError('payment failed', 502, errType);
  return outcome;
}

// Checkout with the payment inside the database transaction: the inventory row stays locked while the provider answers.
async function checkout(ctx) {
  const client = await acquire(ctx);
  try {
    await inSpan(ctx, 'db.availability_check', async (c) => {
      await query(c, client, 'SELECT', 'inventory', 'SELECT quantity, reserved FROM inventory WHERE sku = $1', [ctx.sku]);
    });
    await query(ctx, client, 'BEGIN', null, 'BEGIN', []);
    try {
      await query(ctx, client, 'UPDATE', 'inventory', 'UPDATE inventory SET reserved = reserved + 1 WHERE sku = $1', [ctx.sku]);
      const outcome = await authorizePayment(ctx, 49);
      if (outcome === 'declined') {
        await query(ctx, client, 'ROLLBACK', null, 'ROLLBACK', []);
        return { status: 402, body: '{"error":"declined"}' };
      }
      await query(ctx, client, 'INSERT', 'orders', 'INSERT INTO orders (sku, status) VALUES ($1, $2)', [ctx.sku, 'paid']);
      await query(ctx, client, 'COMMIT', null, 'COMMIT', []);
      ordersPlaced.add(1);
      return { status: 200, body: '{"ok":true}' };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    }
  } finally {
    client.release();
  }
}

const ROUTES = [
  { method: 'GET', re: /^\/api\/products$/, route: '/api/products', handler: listProducts },
  { method: 'GET', re: /^\/api\/products\/[^/]+\/availability$/, route: '/api/products/{id}/availability', handler: availability },
  { method: 'POST', re: /^\/api\/cart$/, route: '/api/cart', handler: addToCart },
  { method: 'POST', re: /^\/api\/checkout$/, route: '/api/checkout', handler: checkout },
];

// ------------------------------------------------------------------------------------------------ server
const ready = { ok: false };
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  // Like a web server's keepalive_requests: a connection is closed after 50 requests, so clients reconnect and Kubernetes spreads them over pods.
  if ((req.socket.served = (req.socket.served ?? 0) + 1) >= 50) res.setHeader('connection', 'close');
  if (path === '/healthz') return sendJson(res, ready.ok ? 200 : 503, '{"status":"ok"}');
  const r = ROUTES.find((x) => x.method === req.method && x.re.test(path));
  if (!r) return sendJson(res, 404, '{"error":"not found"}');
  req.resume();

  const started = performance.now();
  const routeAttr = { 'http.route': r.route };
  activeRequests.add(1, routeAttr);
  const span = tracer.startSpan(`${req.method} ${r.route}`, { kind: SpanKind.SERVER, attributes: { 'http.request.method': req.method, 'http.route': r.route, 'url.path': path } });
  const ctx = { otel: trace.setSpan(context.active(), span), queries: 0, sku: randomSku() };
  let status = 200;
  let errType;
  await context.with(ctx.otel, async () => {
    try {
      const out = await r.handler(ctx);
      status = out.status;
      sendJson(res, status, out.body);
    } catch (e) {
      status = e.status ?? 500;
      errType = errorType(e);
      sendJson(res, status, JSON.stringify({ error: errType }));
    }
  });
  if (LEAKY) retainDebugRecord(r.route);
  const seconds = (performance.now() - started) / 1000;
  activeRequests.add(-1, routeAttr);
  if (status >= 500) errType ??= 'internal';
  const attrs = { 'http.request.method': req.method, 'http.route': r.route, 'http.response.status_code': status, ...(errType ? { 'error.type': errType } : {}) };
  recordWithExemplar(httpDuration, 'http.server.request.duration', seconds, attrs, ctx.otel);
  queriesPerRequest.record(ctx.queries, routeAttr);
  span.setAttribute('http.response.status_code', status);
  if (errType) {
    span.setAttribute('error.type', errType);
    span.setStatus({ code: SpanStatusCode.ERROR, message: errType });
  }
  const sampled = (span.spanContext().traceFlags & 1) !== 0;
  if (sampled || status >= 500) {
    context.with(ctx.otel, () => log(status >= 500 ? 'ERROR' : 'INFO', `${req.method} ${path} ${status} ${Math.round(seconds * 1000)}ms`, {
      'http.request.method': req.method, 'http.route': r.route, 'url.path': path, 'http.request.resend_count': Number(req.headers['x-retry-count'] ?? 0), 'user_agent.original': req.headers['user-agent'] ?? '', 'http.response.status_code': status, 'http.server.duration_ms': Math.round(seconds * 1000), 'db.query_count': ctx.queries, ...(errType ? { 'error.type': errType } : {}),
    }));
  }
  span.end();
});
server.keepAliveTimeout = 65000;

server.listen(8080, () => {
  ready.ok = true;
  log('INFO', `shop-api listening on :8080 (version ${build.version})`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    ready.ok = false;
    server.close();
    await tel.flushAll();
    process.exit(0);
  });
}
