import { useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from 'react';
import { ArrowRight, Lock, Minus, Plus, ShoppingBag, Trash2, Truck } from 'lucide-react';
import { FREE_SHIPPING_THRESHOLD } from '../../data/shop';
import { priceCart } from '../api';
import { EmptyState, money } from '../components';
import { Link, navigate } from '../router';
import { actions, useShop, type Customer } from '../store';

export function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ['Bag', 'Shipping', 'Payment'];
  return (
    <ol className="steps">
      {steps.map((s, i) => (
        <li key={s} className={i + 1 === current ? 'is-active' : i + 1 < current ? 'is-done' : undefined}>
          <span>{i + 1}</span>
          {s}
        </li>
      ))}
    </ol>
  );
}

export function OrderSummary({ editable = false, children }: { editable?: boolean; children?: ReactNode }) {
  const { cart } = useShop();
  const { lines, subtotal, shipping, total } = priceCart(cart);
  const toFree = FREE_SHIPPING_THRESHOLD - subtotal;

  return (
    <aside className="panel summary">
      <h2 className="panel__title">Order summary</h2>
      {!editable && (
        <ul className="summary__items">
          {lines.map((l) => (
            <li key={`${l.productId}-${l.size}`}>
              <span className="summary__thumb">
                <img src={l.product.image} alt="" />
                <span className="summary__qty">{l.qty}</span>
              </span>
              <span className="summary__name">
                {l.product.name}
                <span className="muted">{l.size}</span>
              </span>
              <span>{money(l.total)}</span>
            </li>
          ))}
        </ul>
      )}
      <ul className="lines">
        <li>
          <span>Subtotal</span>
          <span>{money(subtotal)}</span>
        </li>
        <li>
          <span>Shipping</span>
          <span>{shipping === 0 ? 'Free' : money(shipping)}</span>
        </li>
        <li className="lines__total">
          <span>Total</span>
          <span>{money(total)}</span>
        </li>
      </ul>
      {toFree > 0 && subtotal > 0 && (
        <p className="free-ship">
          <Truck size={16} /> Add {money(toFree)} more for free shipping
        </p>
      )}
      {children}
    </aside>
  );
}

export function Cart() {
  const { cart } = useShop();
  const { lines } = priceCart(cart);

  if (lines.length === 0) {
    return (
      <section className="section">
        <h1 className="page-title">Your cart</h1>
        <EmptyState
          icon={<ShoppingBag size={26} />}
          title="Your cart is empty"
          text="Find something for your next day on the mountain."
          action={
            <Link to="/products" className="btn btn--primary">
              Start shopping
            </Link>
          }
        />
      </section>
    );
  }

  return (
    <section className="section">
      <Steps current={1} />
      <h1 className="page-title">Your cart</h1>
      <div className="two-col">
        <ul className="panel cart-lines">
          {lines.map((l) => (
            <li key={`${l.productId}-${l.size}`} className="cart-line">
              <Link to={`/product/${l.product.slug}`} className="cart-line__img">
                <img src={l.product.image} alt={l.product.name} />
              </Link>
              <div className="cart-line__info">
                <Link to={`/product/${l.product.slug}`} className="cart-line__name">
                  {l.product.name}
                </Link>
                <span className="muted">
                  {l.product.color} · Size {l.size}
                </span>
                <span className="muted">{money(l.product.price)} each</span>
              </div>
              <div className="qty">
                <button onClick={() => actions.setQty(l.productId, l.size, l.qty - 1)} aria-label="Decrease quantity">
                  <Minus size={15} />
                </button>
                <span>{l.qty}</span>
                <button onClick={() => actions.setQty(l.productId, l.size, l.qty + 1)} aria-label="Increase quantity">
                  <Plus size={15} />
                </button>
              </div>
              <strong className="cart-line__total">{money(l.total)}</strong>
              <button className="icon-btn" onClick={() => actions.remove(l.productId, l.size)} aria-label={`Remove ${l.product.name}`}>
                <Trash2 size={17} />
              </button>
            </li>
          ))}
        </ul>
        <OrderSummary editable>
          <Link to="/checkout" className="btn btn--primary btn--lg btn--block">
            Checkout <ArrowRight size={18} />
          </Link>
          <Link to="/products" className="btn btn--ghost btn--block">
            Continue shopping
          </Link>
        </OrderSummary>
      </div>
    </section>
  );
}

type Errors = Partial<Record<keyof Customer, string>>;

function validate(c: Customer): Errors {
  const e: Errors = {};
  if (!/^\S+@\S+\.\S+$/.test(c.email)) e.email = 'Enter a valid email address.';
  if (!c.firstName.trim()) e.firstName = 'Required.';
  if (!c.lastName.trim()) e.lastName = 'Required.';
  if (!c.address.trim()) e.address = 'Required.';
  if (!c.city.trim()) e.city = 'Required.';
  if (!/^[A-Za-z0-9 -]{3,10}$/.test(c.postcode.trim())) e.postcode = 'Enter a valid postcode.';
  return e;
}

const COUNTRIES = ['Austria', 'Belgium', 'France', 'Germany', 'Italy', 'Netherlands', 'Norway', 'Spain', 'Sweden', 'Switzerland'];

export function Checkout() {
  const shop = useShop();
  const [form, setForm] = useState<Customer>(shop.customer);
  const [errors, setErrors] = useState<Errors>({});

  if (shop.cart.length === 0) {
    return (
      <section className="section">
        <h1 className="page-title">Checkout</h1>
        <EmptyState
          icon={<ShoppingBag size={26} />}
          title="Nothing to check out"
          text="Your cart is empty. Add some gear first."
          action={
            <Link to="/products" className="btn btn--primary">
              Browse products
            </Link>
          }
        />
      </section>
    );
  }

  const field = (key: keyof Customer, label: string, props: InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className={`field${errors[key] ? ' has-error' : ''}`}>
      <span>{label}</span>
      <input
        value={form[key]}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        aria-invalid={!!errors[key]}
        {...props}
      />
      {errors[key] && <span className="field-error">{errors[key]}</span>}
    </label>
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    actions.saveCustomer(form);
    navigate('/payments');
  };

  return (
    <section className="section">
      <Steps current={2} />
      <h1 className="page-title">Checkout</h1>
      <div className="two-col">
        <form className="panel form" onSubmit={submit} noValidate>
          <h2 className="panel__title">Contact</h2>
          {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
          <h2 className="panel__title">Shipping address</h2>
          <div className="form__row">
            {field('firstName', 'First name', { autoComplete: 'given-name' })}
            {field('lastName', 'Last name', { autoComplete: 'family-name' })}
          </div>
          {field('address', 'Address', { autoComplete: 'street-address' })}
          <div className="form__row">
            {field('city', 'City', { autoComplete: 'address-level2' })}
            {field('postcode', 'Postcode', { autoComplete: 'postal-code' })}
          </div>
          <label className="field">
            <span>Country</span>
            <select value={form.country} onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}>
              {COUNTRIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <div className="form__actions">
            <Link to="/cart" className="btn btn--ghost">
              Back to cart
            </Link>
            <button type="submit" className="btn btn--primary btn--lg">
              Continue to payment <ArrowRight size={18} />
            </button>
          </div>
        </form>
        <OrderSummary>
          <p className="secure muted">
            <Lock size={14} /> Secure checkout
          </p>
        </OrderSummary>
      </div>
    </section>
  );
}
