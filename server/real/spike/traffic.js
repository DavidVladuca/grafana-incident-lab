// k6 script for the capacity spike. Open model (constant-arrival-rate): the rate does not slow down when the system does.
import http from 'k6/http';
import { check } from 'k6';

const RATE = Number(__ENV.RATE);             // total requests/s
const CHECKOUT = Number(__ENV.CHECKOUT);     // checkouts/s (absolute)
const DURATION = __ENV.DURATION || '120s';
const base = 'http://shop-api.wintergear';
const browse = Math.max(RATE - CHECKOUT, 1);
const share = { products: 0.6 / 0.95, availability: 0.25 / 0.95, cart: 0.1 / 0.95 };

function scenario(rate, fn, vus) {
  return { executor: 'constant-arrival-rate', rate: Math.max(Math.round(rate), 1), timeUnit: '1s', duration: DURATION, preAllocatedVUs: vus, maxVUs: vus * 4, exec: fn };
}
const routes = ['/api/products', '/api/availability', '/api/cart', '/api/checkout'];
const thresholds = {};
for (const r of routes) {
  thresholds[`http_req_duration{route:${r}}`] = ['max>=0'];
  thresholds[`http_reqs{route:${r}}`] = ['count>=0'];
}
export const options = {
  thresholds,
  discardResponseBodies: true,
  summaryTrendStats: ['avg', 'p(50)', 'p(95)', 'p(99)', 'max'],
  scenarios: {
    products: scenario(browse * share.products, 'products', 50),
    availability: scenario(browse * share.availability, 'availability', 50),
    cart: scenario(browse * share.cart, 'cart', 20),
    checkout: scenario(CHECKOUT, 'checkout', Math.max(CHECKOUT * 0.6, 20)),
  },
};
const get = (p) => { const r = http.get(`${base}${p}`, { tags: { route: p } }); check(r, { ok: (x) => x.status === 200 }); };
export function products() { get('/api/products'); }
export function availability() { get('/api/availability'); }
export function cart() { get('/api/cart'); }
export function checkout() { const r = http.post(`${base}/api/checkout`, null, { tags: { route: '/api/checkout' } }); check(r, { ok: (x) => x.status === 200 }); }
export function handleSummary(d) {
  const out = { rates: {}, dropped: d.metrics.dropped_iterations ? d.metrics.dropped_iterations.values.count : 0, failed: d.metrics.http_req_failed.values.rate, reqs: d.metrics.http_reqs.values };
  for (const [k, m] of Object.entries(d.metrics)) {
    const mm = k.match(/^http_req_duration\{route:(.+)\}$/);
    if (mm) out.rates[mm[1]] = { p50: m.values['p(50)'], p95: m.values['p(95)'], p99: m.values['p(99)'], max: m.values.max };
  }
  for (const r of routes) {
    const m = d.metrics[`http_reqs{route:${r}}`];
    if (m && out.rates[r]) out.rates[r].count = m.values.count;
  }
  return { stdout: 'SPIKE_RESULT ' + JSON.stringify(out) + '\n' };
}
