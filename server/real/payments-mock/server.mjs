// Mock payment provider. Two deployments of this image play "primary" and "secondary". It emits no telemetry on purpose:
// to the shop it is an external dependency. PUT /chaos sets the provider's condition (the scenario's tail latency and error rate).
import http from 'node:http';

const CAL = { medianMs: 160, sigma: 0.32, minMs: 60, maxMs: 2500, baseErrorRate: 0.002, declineRate: 0.012 };
let chaos = { tailLatencyMs: null, errorRate: 0 };
const seen = new Map(); // idempotency key -> response, so a repeated key is not charged twice
const ledger = new Map(); // checkout id -> number of times this provider charged it

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
async function readJson(req) {
  let raw = '';
  for await (const c of req) raw += c;
  return raw ? JSON.parse(raw) : {};
}

http.createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  try {
    if (req.method === 'GET' && path === '/healthz') return json(res, 200, { ok: true });
    if (req.method === 'GET' && path === '/ledger') return json(res, 200, Object.fromEntries(ledger));
    if (req.method === 'DELETE' && path === '/ledger') {
      ledger.clear();
      seen.clear();
      return json(res, 200, { ok: true });
    }
    if (path === '/chaos') {
      if (req.method === 'PUT') chaos = await readJson(req);
      return json(res, 200, chaos);
    }
    if (req.method === 'POST' && path === '/authorize') {
      const key = req.headers['idempotency-key'];
      if (key && seen.has(key)) return json(res, 200, { ...seen.get(key), duplicate: true });
      const range = chaos.tailLatencyMs;
      const ms = range ? range[0] + Math.random() * (range[1] - range[0]) : Math.min(CAL.maxMs, Math.max(CAL.minMs, CAL.medianMs * Math.exp(CAL.sigma * gauss())));
      await sleep(ms);
      if (Math.random() < CAL.baseErrorRate + (chaos.errorRate ?? 0)) return json(res, 503, { error: 'unavailable' });
      if (Math.random() < CAL.declineRate) return json(res, 402, { error: 'declined' });
      const checkout = req.headers['x-checkout-id'];
      if (checkout) ledger.set(checkout, (ledger.get(checkout) ?? 0) + 1);
      const out = { authorized: true, id: Math.random().toString(36).slice(2) };
      if (key) seen.set(key, out);
      return json(res, 200, out);
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 400, { error: e.message });
  }
}).listen(8080);
