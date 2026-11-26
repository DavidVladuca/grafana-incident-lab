// Customer traffic for the real backend (k6). Open model: requests arrive at a fixed rate whatever the shop does, like customers.
// The mix is the generator's: 400 req/s at x1 (240 product listings, 100 availability checks, 40 cart adds, 20 checkouts), scaled by
// TRAFFIC_MULTIPLIER. The operator restarts this deployment with a new multiplier when the scenario changes.
// A failed request (no answer, a 5xx, or a 429) is retried up to three times. Which way is the customers' client setting, read from the
// operator every few seconds: at once (the default), or with exponential back-off and jitter.
import http from 'k6/http';
import { sleep } from 'k6';

const M = Number(__ENV.TRAFFIC_MULTIPLIER || 1);
const TARGET = __ENV.TARGET || 'http://shop-api.wintergear';
const OPERATOR = __ENV.OPERATOR || 'http://lab-operator.lab-system:4410';
const RETRIES = 3;

function arrival(perSecond, exec, vus) {
  return { executor: 'constant-arrival-rate', rate: Math.max(1, Math.round(perSecond * M)), timeUnit: '1s', duration: '24h', preAllocatedVUs: Math.ceil(vus * M), maxVUs: Math.ceil(vus * M * 8), exec };
}
export const options = {
  discardResponseBodies: true,
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  scenarios: {
    products: arrival(240, 'products', 10),
    availability: arrival(100, 'availability', 10),
    cart: arrival(40, 'cart', 5),
    checkout: arrival(20, 'checkout', 30),
  },
};
// A few popular items take a large share of the traffic.
const sku = () => (Math.random() < 0.3 ? 1 + Math.floor(Math.random() * 40) : 1 + Math.floor(Math.random() * 5000));

// the client setting, refreshed by whichever iteration finds it stale (each VU keeps its own copy)
let backoff = false;
let checkedAt = 0;
function clientBackoff() {
  const now = Date.now();
  if (now - checkedAt > 5000) {
    checkedAt = now;
    const r = http.get(`${OPERATOR}/client-config`, { timeout: '2s', responseType: 'text', tags: { name: 'client-config' } });
    if (r.status === 200) backoff = JSON.parse(r.body).clientBackoff === true;
  }
  return backoff;
}
const failed = (r) => r.status === 0 || r.status >= 500 || r.status === 429;

/** One customer action. The same checkout id goes with every attempt of a checkout, so a provider that deduplicates by it can. */
function attempt(send) {
  let r;
  for (let n = 0; n <= RETRIES; n++) {
    r = send(n);
    if (!failed(r) || n === RETRIES) return r;
    // without back-off the client tries again at once; with it, it waits 0.5 s, 1 s, 2 s (+-50%)
    if (clientBackoff()) sleep(0.5 * 2 ** n * (0.5 + Math.random()));
  }
  return r;
}
const headers = (n, extra) => ({ headers: { 'x-retry-count': String(n), ...extra } });

export function products() {
  attempt((n) => http.get(`${TARGET}/api/products`, headers(n)));
}
export function availability() {
  const s = sku();
  attempt((n) => http.get(`${TARGET}/api/products/sku-${s}/availability`, headers(n)));
}
export function cart() {
  attempt((n) => http.post(`${TARGET}/api/cart`, null, headers(n)));
}
export function checkout() {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  attempt((n) => http.post(`${TARGET}/api/checkout`, null, headers(n, { 'x-checkout-id': id })));
}
