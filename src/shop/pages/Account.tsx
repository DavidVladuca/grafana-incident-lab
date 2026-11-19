import { Heart, Mountain, Package } from 'lucide-react';
import { PRODUCTS } from '../../data/shop';
import { fetchOrders } from '../api';
import { EmptyState, money, ProductCard, RequestView } from '../components';
import { Link } from '../router';
import { useShop } from '../store';
import { useRequest } from '../useRequest';

export function Account() {
  const { orders, customer } = useShop();
  const { state, reload } = useRequest(() => fetchOrders(orders), String(orders.length));

  return (
    <section className="section">
      <h1 className="page-title">Hi, {customer.firstName}</h1>
      <div className="two-col two-col--account">
        <div>
          <h2 className="section-title section-title--sm">Order history</h2>
          <RequestView state={state} onRetry={reload}>
            {(list) => (
              <ul className="orders">
                {list.map((o) => (
                  <li key={o.id} className="panel order">
                    <div className="order__head">
                      <Package size={18} />
                      <strong>{o.id}</strong>
                      <span className="muted">{new Date(o.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                      <span className={`pill pill--${o.status.toLowerCase()}`}>{o.status}</span>
                      <strong className="order__total">{money(o.total)}</strong>
                    </div>
                    <span className="muted">
                      {o.lines.map((l) => `${l.qty} × ${l.name}`).join(', ')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </RequestView>
        </div>
        <aside className="panel">
          <h2 className="panel__title">Account details</h2>
          <p>
            {customer.firstName} {customer.lastName}
            <br />
            <span className="muted">{customer.email}</span>
          </p>
          <p className="muted">
            {customer.address}
            <br />
            {customer.postcode} {customer.city}, {customer.country}
          </p>
          <p className="muted">Visa ending 4242 · Default</p>
          <Link to="/wishlist" className="link-accent">
            Your wishlist
          </Link>
        </aside>
      </div>
    </section>
  );
}

export function Wishlist() {
  const { wishlist } = useShop();
  const items = PRODUCTS.filter((p) => wishlist.includes(p.id));

  return (
    <section className="section">
      <h1 className="page-title">Wishlist</h1>
      {items.length === 0 ? (
        <EmptyState
          icon={<Heart size={26} />}
          title="No saved items yet"
          text="Tap the heart on any product to save it for later."
          action={
            <Link to="/products" className="btn btn--primary">
              Browse products
            </Link>
          }
        />
      ) : (
        <ul className="pgrid">
          {items.map((p) => (
            <ProductCard key={p.id} product={p} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function NotFound() {
  return (
    <section className="section">
      <EmptyState
        icon={<Mountain size={26} />}
        title="Off-piste"
        text="We couldn't find that page."
        action={
          <Link to="/" className="btn btn--primary">
            Back to home
          </Link>
        }
      />
    </section>
  );
}
