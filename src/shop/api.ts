// Fake shop API. Every call reads the shared sim state and injects latency
// and failures for the services it depends on. Swap for a real backend later.
import { getState, type ServiceId } from '../sim/state';
import {
  FREE_SHIPPING_THRESHOLD,
  PAST_ORDERS,
  PRODUCTS,
  SHIPPING_FEE,
  type CategoryId,
  type Order,
  type Product,
} from '../data/shop';
import type { CartItem, Customer } from './store';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simulate a request that depends on the given services (the database always counts). */
async function call<T>(services: ServiceId[], run: () => T): Promise<T> {
  const state = getState();
  const deps = [...new Set<ServiceId>([...services, 'database'])].map((id) => state.services[id]);

  const latency = 120 + Math.random() * 120 + Math.max(...deps.map((d) => d.latencyMs));
  const stalls = deps.map((d) => (d.stall && Math.random() < d.stall.rate ? d.stall.ms : 0));
  await sleep(latency + Math.max(...stalls));

  const survive = deps.reduce((p, d) => p * (1 - d.errorRate), 1);
  if (Math.random() > survive) {
    throw new ApiError(500, 'Internal server error');
  }
  return run();
}

export interface ProductQuery {
  category?: CategoryId;
  q?: string;
  featured?: boolean;
  sort?: 'featured' | 'price-asc' | 'price-desc' | 'rating';
}

export const fetchProducts = (query: ProductQuery = {}) =>
  call(['catalog'], () => {
    const q = query.q?.trim().toLowerCase();
    let list = PRODUCTS.filter(
      (p) =>
        (!query.category || p.category === query.category) &&
        (!query.featured || p.featured) &&
        (!q || `${p.name} ${p.tagline} ${p.category}`.toLowerCase().includes(q)),
    );
    if (query.sort === 'price-asc') list = [...list].sort((a, b) => a.price - b.price);
    if (query.sort === 'price-desc') list = [...list].sort((a, b) => b.price - a.price);
    if (query.sort === 'rating') list = [...list].sort((a, b) => b.rating - a.rating);
    return list;
  });

export const fetchProduct = (slug: string) =>
  call(['catalog'], () => {
    const product = PRODUCTS.find((p) => p.slug === slug);
    if (!product) throw new ApiError(404, 'Product not found');
    return product;
  });

export const fetchOrders = (placed: Order[]) => call(['payments'], () => [...placed, ...PAST_ORDERS]);

export function getProduct(id: string): Product | undefined {
  return PRODUCTS.find((p) => p.id === id);
}

export function priceCart(cart: CartItem[]) {
  const lines = cart.flatMap((item) => {
    const product = getProduct(item.productId);
    return product ? [{ ...item, product, total: product.price * item.qty }] : [];
  });
  const subtotal = lines.reduce((sum, l) => sum + l.total, 0);
  const shipping = subtotal === 0 || subtotal >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE;
  return { lines, subtotal, shipping, total: subtotal + shipping };
}

export interface PlaceOrderInput {
  cart: CartItem[];
  customer: Customer;
  card: { last4: string; brand: string };
}

/** Charges the card and creates the order: depends on checkout + payments. */
export const placeOrder = ({ cart }: PlaceOrderInput) =>
  call(['checkout', 'payments'], (): Order => {
    const { lines, total } = priceCart(cart);
    if (lines.length === 0) throw new ApiError(400, 'Your bag is empty');
    return {
      id: `WG-${Math.floor(10500 + Math.random() * 89000)}`,
      date: new Date().toISOString().slice(0, 10),
      total,
      status: 'Paid',
      lines: lines.map((l) => ({
        productId: l.productId,
        name: l.product.name,
        size: l.size,
        qty: l.qty,
        price: l.product.price,
      })),
    };
  });
