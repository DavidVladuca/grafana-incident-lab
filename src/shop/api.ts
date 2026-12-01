// Fake shop API. Every call takes as long, and fails as often, as the endpoints it depends on do right now in the
// game's telemetry (src/sim/state.ts). Swap for a real backend later.
import type { ShopRoute } from '../game/session';
import { getShopHealth } from '../sim/state';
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
import { draw } from './traffic';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simulate a request that depends on the given endpoints. */
async function call<T>(routes: ShopRoute[], run: () => T, failure = 'Internal server error'): Promise<T> {
  const { delayMs, outcome } = draw(getShopHealth(), routes);
  await sleep(delayMs);
  if (outcome === 'rejected') throw new ApiError(429, 'The shop is very busy right now');
  if (outcome === 'failed') throw new ApiError(500, failure);
  return run();
}

export interface ProductQuery {
  category?: CategoryId;
  q?: string;
  featured?: boolean;
  sort?: 'featured' | 'price-asc' | 'price-desc' | 'rating';
}

export const fetchProducts = (query: ProductQuery = {}) =>
  call(['products'], () => {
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
  call(['products', 'availability'], () => {
    const product = PRODUCTS.find((p) => p.slug === slug);
    if (!product) throw new ApiError(404, 'Product not found');
    return product;
  });

export const fetchOrders = (placed: Order[]) => call(['products'], () => [...placed, ...PAST_ORDERS]);

/** The server's side of putting something in the cart, which itself lives in the browser. */
export const addToCart = () => call(['cart'], () => undefined, 'We could not add this to your cart');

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

/** Charges the card and creates the order. */
export const placeOrder = ({ cart }: PlaceOrderInput) =>
  call(['checkout'], (): Order => {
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
  }, 'We could not complete your order');
