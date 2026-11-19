// Fake shop API. Every call reads the shared sim state and injects latency
// and failures for the services it depends on. Swap for a real backend later.
import { getState, type ServiceId } from '../sim/state';

export interface Product {
  id: string;
  name: string;
  price: number;
  tag: string;
  hue: number;
}

export interface Payment {
  id: string;
  date: string;
  amount: number;
  status: 'Paid' | 'Refunded';
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const PRODUCTS: Product[] = [
  { id: 'p1', name: 'Trail Backpack', price: 89, tag: 'Outdoor', hue: 24 },
  { id: 'p2', name: 'Insulated Bottle', price: 29, tag: 'Outdoor', hue: 200 },
  { id: 'p3', name: 'Wireless Headphones', price: 149, tag: 'Audio', hue: 262 },
  { id: 'p4', name: 'Desk Lamp', price: 45, tag: 'Home', hue: 48 },
  { id: 'p5', name: 'Canvas Sneakers', price: 64, tag: 'Apparel', hue: 340 },
  { id: 'p6', name: 'Ceramic Mug Set', price: 38, tag: 'Home', hue: 150 },
];

const PAYMENTS: Payment[] = [
  { id: 'ORD-1042', date: 'Nov 12', amount: 118, status: 'Paid' },
  { id: 'ORD-1031', date: 'Nov 03', amount: 64, status: 'Paid' },
  { id: 'ORD-0998', date: 'Oct 21', amount: 29, status: 'Refunded' },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simulate a request that depends on the given services (the database always counts). */
async function call<T>(services: ServiceId[], run: () => T): Promise<T> {
  const state = getState();
  const deps = [...new Set<ServiceId>([...services, 'database'])].map((id) => state.services[id]);

  const latency = 120 + Math.random() * 120 + Math.max(...deps.map((d) => d.latencyMs));
  await sleep(latency);

  const survive = deps.reduce((p, d) => p * (1 - d.errorRate), 1);
  if (Math.random() > survive) {
    throw new ApiError(500, 'Internal server error');
  }
  return run();
}

export const fetchProducts = () => call(['catalog'], () => PRODUCTS);
export const fetchPayments = () => call(['payments'], () => PAYMENTS);
export const submitCheckout = () => call(['checkout', 'payments'], () => ({ orderId: 'ORD-1043' }));
