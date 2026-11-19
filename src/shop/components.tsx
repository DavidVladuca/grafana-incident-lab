import { useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Heart, Loader2, ShoppingCart, Star } from 'lucide-react';
import type { Product } from '../data/shop';
import type { RequestState } from './useRequest';
import { Link } from './router';
import { actions, useShop } from './store';

export const money = (n: number) =>
  `€${n.toLocaleString('en-IE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Renders loading / error / content for a useRequest result. */
export function RequestView<T>({
  state,
  onRetry,
  loading,
  children,
}: {
  state: RequestState<T>;
  onRetry: () => void;
  loading?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') {
    return (
      <>
        {loading ?? (
          <div className="notice">
            <Loader2 className="spin" size={22} />
            Loading…
          </div>
        )}
      </>
    );
  }
  if (state.status === 'error') {
    return (
      <div className="notice notice--error" role="alert">
        <AlertTriangle size={22} />
        <strong>Something went wrong</strong>
        <span>{state.message}. Please try again.</span>
        <button className="btn" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

export function Logo() {
  return (
    <svg width="44" height="26" viewBox="0 0 44 26" aria-hidden="true">
      <defs>
        <linearGradient id="wg-logo" x1="0" x2="1">
          <stop offset="0" stopColor="#f26a1b" />
          <stop offset="1" stopColor="#f59a3c" />
        </linearGradient>
      </defs>
      <path
        d="M2 24 L15 6 L22 15 L30 3 L42 24"
        fill="none"
        stroke="url(#wg-logo)"
        strokeWidth="3.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path d="M11 24 L18 15" stroke="url(#wg-logo)" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Stars({ rating, count }: { rating: number; count?: number }) {
  return (
    <span className="stars" aria-label={`${rating} out of 5 stars`}>
      {Array.from({ length: 5 }, (_, i) => (
        <Star
          key={i}
          size={14}
          strokeWidth={1.5}
          color="#f5a524"
          fill={i < Math.round(rating) ? '#f5a524' : 'none'}
        />
      ))}
      <span className="stars__text">
        {rating.toFixed(1)}
        {count !== undefined && <span className="muted"> ({count})</span>}
      </span>
    </span>
  );
}

export function WishButton({ productId, className = '' }: { productId: string; className?: string }) {
  const { wishlist } = useShop();
  const on = wishlist.includes(productId);
  return (
    <button
      className={`wish ${on ? 'wish--on' : ''} ${className}`}
      aria-pressed={on}
      aria-label={on ? 'Remove from wishlist' : 'Save to wishlist'}
      onClick={(e) => {
        e.preventDefault();
        actions.toggleWishlist(productId);
      }}
    >
      <Heart size={17} strokeWidth={1.8} fill={on ? 'currentColor' : 'none'} />
    </button>
  );
}

/** Small "added" confirmation that flips back after a moment. */
export function useFlash(ms = 1600) {
  const [on, setOn] = useState(false);
  const flash = () => {
    setOn(true);
    window.setTimeout(() => setOn(false), ms);
  };
  return [on, flash] as const;
}

export function ProductCard({ product }: { product: Product }) {
  const [added, flash] = useFlash();
  const to = `/product/${product.slug}`;

  return (
    <li className="pcard">
      <Link to={to} className="pcard__media">
        <img src={product.image} alt={product.name} loading="lazy" draggable={false} />
        {product.badge && <span className={`badge badge--${product.badge.toLowerCase()}`}>{product.badge}</span>}
      </Link>
      <WishButton productId={product.id} className="pcard__wish" />
      <div className="pcard__body">
        <Link to={to} className="pcard__name">
          {product.name}
        </Link>
        <span className="pcard__price">
          {money(product.price)}
          {product.compareAt && <s className="muted">{money(product.compareAt)}</s>}
        </span>
        <button
          className={`btn btn--outline btn--sm pcard__add${added ? ' is-added' : ''}`}
          onClick={() => {
            actions.addToCart(product.id, product.sizes[Math.floor(product.sizes.length / 2)]);
            flash();
          }}
        >
          {added ? <Check size={15} strokeWidth={2} /> : <ShoppingCart size={15} strokeWidth={1.8} />}
          {added ? 'Added' : 'Add to cart'}
        </button>
      </div>
    </li>
  );
}

export function ProductGridSkeleton({ count = 7 }: { count?: number }) {
  return (
    <ul className="pgrid" aria-busy="true" aria-label="Loading products">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="pcard pcard--skeleton">
          <div className="pcard__media" />
          <div className="pcard__body">
            <span className="sk sk--line" />
            <span className="sk sk--short" />
            <span className="sk sk--btn" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty__icon">{icon}</span>
      <strong>{title}</strong>
      <span className="muted">{text}</span>
      {action}
    </div>
  );
}
