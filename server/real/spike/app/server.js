// Capacity spike only: a minimal stand-in for shop-api with the same work per route as the real one will do.
import http from 'node:http';
import pg from 'pg';

const pool = new pg.Pool({ host: process.env.PGHOST, user: 'shop', password: 'shop', database: 'shop', max: Number(process.env.POOL ?? 10) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SKUS = 5000;
const sku = () => 1 + Math.floor(Math.random() * SKUS);
const catalog = JSON.stringify(Array.from({ length: 24 }, (_, i) => ({ id: i + 1, name: `item ${i + 1}`, price: 49 + i })));

async function products(res) {
  if (Math.random() < 0.85) return json(res, 200, catalog);
  const r = await pool.query('SELECT sku, name, price FROM inventory ORDER BY sku LIMIT 24 OFFSET $1', [sku() % 4000]);
  return json(res, 200, r.rows);
}
async function availability(res) {
  const r = await pool.query("SELECT count(*)::int AS reserved FROM reservations WHERE sku = $1 AND status = 'held'", [sku()]);
  const i = await pool.query('SELECT quantity FROM inventory WHERE sku = $1', [sku()]);
  return json(res, 200, { reserved: r.rows[0].reserved, quantity: i.rows[0]?.quantity ?? 0 });
}
async function cart(res) {
  await pool.query('SELECT sku, name, price FROM inventory WHERE sku = ANY($1)', [[sku(), sku(), sku()]]);
  return json(res, 200, { ok: true });
}
// healthy path: reserve and commit, pay outside the transaction, confirm
async function checkout(res) {
  const s = sku();
  let c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE inventory SET quantity = quantity - 1 WHERE sku = $1', [s]);
    await c.query("INSERT INTO reservations (sku, status) VALUES ($1, 'held')", [s]);
    await c.query('COMMIT');
  } finally { c.release(); }
  await sleep(120 + Math.random() * 180); // payment provider
  c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("UPDATE reservations SET status = 'confirmed' WHERE id = (SELECT max(id) FROM reservations WHERE sku = $1)", [s]);
    await c.query('COMMIT');
  } finally { c.release(); }
  return json(res, 200, { ok: true });
}
function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
const routes = { '/api/products': products, '/api/availability': availability, '/api/cart': cart, '/api/checkout': checkout };
http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/healthz') return json(res, 200, 'ok');
  const h = routes[path];
  if (!h) return json(res, 404, 'nope');
  try { await h(res); } catch (e) { if (!res.headersSent) json(res, 500, { error: e.message }); }
}).listen(8080);
setInterval(() => {}, 1 << 30);
