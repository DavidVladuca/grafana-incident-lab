import { useState, type FormEvent, type InputHTMLAttributes } from 'react';
import { AlertTriangle, CheckCircle2, CreditCard, Loader2, Lock, MapPin, Package, ShoppingBag } from 'lucide-react';
import { placeOrder, priceCart } from '../api';
import { EmptyState, money } from '../components';
import { Link, navigate } from '../router';
import { actions, useShop } from '../store';
import { OrderSummary, Steps } from './Checkout';

type Status = { kind: 'idle' } | { kind: 'paying' } | { kind: 'error'; message: string };

const SAVED_CARD = { brand: 'Visa', last4: '4242', expiry: '08/28' };

const digits = (s: string) => s.replace(/\D/g, '');

function luhn(num: string) {
  let sum = 0;
  for (let i = 0; i < num.length; i++) {
    let d = Number(num[num.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return num.length >= 13 && sum % 10 === 0;
}

function brandOf(num: string) {
  if (/^4/.test(num)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(num)) return 'Mastercard';
  if (/^3[47]/.test(num)) return 'Amex';
  return 'Card';
}

interface CardForm {
  number: string;
  name: string;
  expiry: string;
  cvc: string;
}

function validateCard(c: CardForm) {
  const e: Partial<Record<keyof CardForm, string>> = {};
  if (!luhn(digits(c.number))) e.number = 'Enter a valid card number.';
  if (!c.name.trim()) e.name = 'Required.';
  const m = /^(\d{2})\s*\/\s*(\d{2})$/.exec(c.expiry);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 12) e.expiry = 'Use MM/YY.';
  else {
    const exp = new Date(2000 + Number(m[2]), Number(m[1]));
    if (exp < new Date()) e.expiry = 'This card has expired.';
  }
  if (!/^\d{3,4}$/.test(c.cvc)) e.cvc = '3 or 4 digits.';
  return e;
}

export function Payments() {
  const shop = useShop();
  const { total } = priceCart(shop.cart);
  const [method, setMethod] = useState<'saved' | 'new'>('saved');
  const [card, setCard] = useState<CardForm>({ number: '', name: '', expiry: '', cvc: '' });
  const [errors, setErrors] = useState<Partial<Record<keyof CardForm, string>>>({});
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  if (shop.cart.length === 0) {
    return (
      <section className="section">
        <h1 className="page-title">Payment</h1>
        <EmptyState
          icon={<ShoppingBag size={26} />}
          title="Nothing to pay for"
          text="Your cart is empty. Previous orders are in your account."
          action={
            <div className="row-gap">
              <Link to="/products" className="btn btn--primary">
                Browse products
              </Link>
              <Link to="/account" className="btn btn--outline">
                View orders
              </Link>
            </div>
          }
        />
      </section>
    );
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let paidWith = SAVED_CARD;
    if (method === 'new') {
      const found = validateCard(card);
      setErrors(found);
      if (Object.keys(found).length > 0) return;
      const num = digits(card.number);
      paidWith = { brand: brandOf(num), last4: num.slice(-4), expiry: card.expiry };
    }
    setStatus({ kind: 'paying' });
    try {
      const order = await placeOrder({ cart: shop.cart, customer: shop.customer, card: paidWith });
      actions.recordOrder(order);
      navigate(`/order/${order.id}`);
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Payment failed' });
    }
  };

  const c = shop.customer;
  const cardField = (key: keyof CardForm, label: string, props: InputHTMLAttributes<HTMLInputElement>) => (
    <label className={`field${errors[key] ? ' has-error' : ''}`}>
      <span>{label}</span>
      <input value={card[key]} onChange={(ev) => setCard((f) => ({ ...f, [key]: ev.target.value }))} {...props} />
      {errors[key] && <span className="field-error">{errors[key]}</span>}
    </label>
  );

  return (
    <section className="section">
      <Steps current={3} />
      <h1 className="page-title">Payment</h1>
      <div className="two-col">
        <form className="panel form" onSubmit={submit} noValidate>
          <div className="ship-to">
            <MapPin size={18} />
            <div>
              <strong>
                {c.firstName} {c.lastName}
              </strong>
              <span className="muted">
                {c.address}, {c.postcode} {c.city}, {c.country}
              </span>
              <span className="muted">{c.email}</span>
            </div>
            <Link to="/checkout" className="link-accent">
              Edit
            </Link>
          </div>

          <h2 className="panel__title">Payment method</h2>
          <div className="methods" role="radiogroup">
            <label className={`method${method === 'saved' ? ' is-active' : ''}`}>
              <input type="radio" name="method" checked={method === 'saved'} onChange={() => setMethod('saved')} />
              <CreditCard size={20} />
              <span>
                <strong>
                  {SAVED_CARD.brand} ending {SAVED_CARD.last4}
                </strong>
                <span className="muted">Expires {SAVED_CARD.expiry} · Default</span>
              </span>
            </label>
            <label className={`method${method === 'new' ? ' is-active' : ''}`}>
              <input type="radio" name="method" checked={method === 'new'} onChange={() => setMethod('new')} />
              <CreditCard size={20} />
              <span>
                <strong>New card</strong>
                <span className="muted">Visa, Mastercard, Amex</span>
              </span>
            </label>
          </div>

          {method === 'new' && (
            <div className="card-form">
              {cardField('number', 'Card number', { inputMode: 'numeric', autoComplete: 'cc-number', placeholder: '4242 4242 4242 4242' })}
              {cardField('name', 'Name on card', { autoComplete: 'cc-name' })}
              <div className="form__row">
                {cardField('expiry', 'Expiry', { placeholder: 'MM/YY', autoComplete: 'cc-exp' })}
                {cardField('cvc', 'CVC', { inputMode: 'numeric', autoComplete: 'cc-csc', placeholder: '123' })}
              </div>
              <p className="muted small">This is a demo shop — no real payment is taken.</p>
            </div>
          )}

          {status.kind === 'error' && (
            <div className="inline-error" role="alert">
              <AlertTriangle size={18} />
              <span>
                <strong>Payment failed.</strong> {status.message}. Your card was not charged — please try again.
              </span>
            </div>
          )}

          <button type="submit" className="btn btn--primary btn--lg btn--block" disabled={status.kind === 'paying'}>
            {status.kind === 'paying' ? (
              <>
                <Loader2 className="spin" size={18} /> Processing payment…
              </>
            ) : (
              <>
                <Lock size={17} /> Pay {money(total)}
              </>
            )}
          </button>
        </form>
        <OrderSummary />
      </div>
    </section>
  );
}

export function OrderConfirmation({ id }: { id: string }) {
  const { orders, customer } = useShop();
  const order = orders.find((o) => o.id === id);

  if (!order) {
    return (
      <section className="section">
        <EmptyState
          icon={<Package size={26} />}
          title="Order not found"
          text={`We couldn't find order ${id}.`}
          action={
            <Link to="/account" className="btn btn--outline">
              View your orders
            </Link>
          }
        />
      </section>
    );
  }

  return (
    <section className="section confirm">
      <div className="confirm__head">
        <CheckCircle2 size={44} strokeWidth={1.6} />
        <h1>Thank you, {customer.firstName}!</h1>
        <p className="muted">
          Order <strong>{order.id}</strong> is confirmed. A receipt is on its way to {customer.email}.
        </p>
      </div>
      <div className="panel">
        <ul className="lines">
          {order.lines.map((l) => (
            <li key={`${l.productId}-${l.size}`}>
              <span>
                {l.name} <span className="muted">· {l.size} × {l.qty}</span>
              </span>
              <span>{money(l.price * l.qty)}</span>
            </li>
          ))}
          <li className="lines__total">
            <span>Total paid</span>
            <span>{money(order.total)}</span>
          </li>
        </ul>
      </div>
      <div className="row-gap center">
        <Link to="/products" className="btn btn--primary">
          Continue shopping
        </Link>
        <Link to="/account" className="btn btn--outline">
          View orders
        </Link>
      </div>
    </section>
  );
}
