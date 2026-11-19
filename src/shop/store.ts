// Client-side shop state (cart, wishlist, checkout details, placed orders).
// Persisted in localStorage so every shop tab (iframe) shares it; the
// `storage` event keeps other open tabs in sync.
import { useSyncExternalStore } from 'react';
import { DEMO_CUSTOMER, type Order } from '../data/shop';

export interface CartItem {
  productId: string;
  size: string;
  qty: number;
}

export type Customer = typeof DEMO_CUSTOMER;

export interface ShopState {
  cart: CartItem[];
  wishlist: string[];
  customer: Customer;
  orders: Order[];
}

const STORAGE_KEY = 'wintergear:shop';

const initialState = (): ShopState => ({
  // Two items in the bag so Checkout and Payments have something to work with.
  cart: [
    { productId: 'wg-101', size: 'M', qty: 1 },
    { productId: 'wg-106', size: 'One size', qty: 1 },
  ],
  wishlist: [],
  customer: { ...DEMO_CUSTOMER },
  orders: [],
});

function load(): ShopState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...initialState(), ...(JSON.parse(raw) as Partial<ShopState>) };
  } catch {
    // storage unavailable or corrupt — start fresh
  }
  return initialState();
}

let state = load();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function set(update: (s: ShopState) => ShopState) {
  state = update(state);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
  emit();
}

window.addEventListener('storage', (e) => {
  if (e.key === STORAGE_KEY) {
    state = load();
    emit();
  }
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useShop(): ShopState {
  return useSyncExternalStore(subscribe, () => state);
}

export const cartCount = (s: ShopState) => s.cart.reduce((n, i) => n + i.qty, 0);

export const actions = {
  addToCart(productId: string, size: string, qty = 1) {
    set((s) => {
      const existing = s.cart.find((i) => i.productId === productId && i.size === size);
      const cart = existing
        ? s.cart.map((i) => (i === existing ? { ...i, qty: Math.min(i.qty + qty, 10) } : i))
        : [...s.cart, { productId, size, qty }];
      return { ...s, cart };
    });
  },
  setQty(productId: string, size: string, qty: number) {
    set((s) => ({
      ...s,
      cart: s.cart
        .map((i) => (i.productId === productId && i.size === size ? { ...i, qty: Math.min(qty, 10) } : i))
        .filter((i) => i.qty > 0),
    }));
  },
  remove(productId: string, size: string) {
    set((s) => ({ ...s, cart: s.cart.filter((i) => !(i.productId === productId && i.size === size)) }));
  },
  clearCart() {
    set((s) => ({ ...s, cart: [] }));
  },
  toggleWishlist(productId: string) {
    set((s) => ({
      ...s,
      wishlist: s.wishlist.includes(productId)
        ? s.wishlist.filter((id) => id !== productId)
        : [...s.wishlist, productId],
    }));
  },
  saveCustomer(customer: Customer) {
    set((s) => ({ ...s, customer }));
  },
  recordOrder(order: Order) {
    set((s) => ({ ...s, orders: [order, ...s.orders], cart: [] }));
  },
};
