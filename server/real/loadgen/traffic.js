// Customer traffic for the real backend (k6). Open model: requests arrive at a fixed rate whatever the shop does, like customers.
// The mix is the generator's: 400 req/s at x1 (240 product listings, 100 availability checks, 40 cart adds, 20 checkouts), scaled by
// TRAFFIC_MULTIPLIER. The operator restarts this deployment with a new multiplier when the scenario changes.
import http from 'k6/http';

const M = Number(__ENV.TRAFFIC_MULTIPLIER || 1);
const TARGET = __ENV.TARGET || 'http://shop-api.wintergear';

function arrival(perSecond, exec, vus) {
  return { executor: 'constant-arrival-rate', rate: Math.max(1, Math.round(perSecond * M)), timeUnit: '1s', duration: '24h', preAllocatedVUs: Math.ceil(vus * M), maxVUs: Math.ceil(vus * M * 6), exec };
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
export function products() {
  http.get(`${TARGET}/api/products`);
}
export function availability() {
  http.get(`${TARGET}/api/products/sku-${sku()}/availability`);
}
export function cart() {
  http.post(`${TARGET}/api/cart`);
}
export function checkout() {
  http.post(`${TARGET}/api/checkout`);
}
