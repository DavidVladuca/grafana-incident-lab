// Shop API. Every call experiences what customers really experience on its route right now: latency, server errors
// and "too many requests" are drawn from the request metrics of the current run (see customer.ts and sample.ts).
// With no game running, or when the controller is unreachable, the shop is healthy. Swap for a real backend later.
import { ensureFresh, experienceFor, paymentFailureRatio } from './customer';
import { paymentFails, sampleCall } from './sample';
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

/** One call that touches the given routes. It takes as long as its slowest route and fails if any of them fails. */
async function call<T>(routes: string[], run: () => T, { payment = false } = {}): Promise<T> {
  await ensureFresh();
  const samples = routes.map((route) => sampleCall(experienceFor(route)));
  await sleep(Math.max(...samples.map((s) => s.latencyMs)));

  if (samples.some((s) => s.outcome === 'throttled')) throw new ApiError(429, 'Too many requests. Please wait a moment and try again.');
  if (samples.some((s) => s.outcome === 'error')) throw new ApiError(500, 'Internal server error');
  if (payment && paymentFails(paymentFailureRatio())) throw new ApiError(502, 'Your payment could not be processed. Please try again.');
  return run();
}

export interface ProductQuery {
  category?: CategoryId;
  q?: string;
  featured?: boolean;
  sort?: 'featured' | 'price-asc' | 'price-desc' | 'rating';
}

export const fetchProducts = (query: ProductQuery = {}) =>
  call(['/api/products'], () => {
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
  call(['/api/products', '/api/products/{id}/availability'], () => {
    const product = PRODUCTS.find((p) => p.slug === slug);
    if (!product) throw new ApiError(404, 'Product not found');
    return product;
  });

export const fetchOrders = (placed: Order[]) => call(['/api/cart'], () => [...placed, ...PAST_ORDERS]);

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
  call(['/api/checkout'], (): Order => {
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
  }, { payment: true });
