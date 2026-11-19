import { useState } from 'react';
import { CheckCircle2, Loader2, AlertTriangle } from 'lucide-react';
import { submitCheckout } from '../api';
import { money } from '../components';

const CART = [
  { id: 'p1', name: 'Trail Backpack', qty: 1, price: 89 },
  { id: 'p6', name: 'Ceramic Mug Set', qty: 1, price: 38 },
];

type Status = { kind: 'idle' } | { kind: 'paying' } | { kind: 'error'; message: string } | { kind: 'done'; orderId: string };

export function Checkout() {
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const subtotal = CART.reduce((sum, i) => sum + i.price * i.qty, 0);
  const shipping = subtotal > 75 ? 0 : 6;

  const placeOrder = async () => {
    setStatus({ kind: 'paying' });
    try {
      const { orderId } = await submitCheckout();
      setStatus({ kind: 'done', orderId });
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : 'Payment failed' });
    }
  };

  if (status.kind === 'done') {
    return (
      <div className="notice notice--ok">
        <CheckCircle2 size={28} />
        <strong>Order placed!</strong>
        <span>Your order {status.orderId} is on its way.</span>
      </div>
    );
  }

  return (
    <div className="checkout">
      <h1 className="section-title">Checkout</h1>
      <div className="panel">
        <ul className="lines">
          {CART.map((i) => (
            <li key={i.id}>
              <span>
                {i.name} × {i.qty}
              </span>
              <span>{money(i.price * i.qty)}</span>
            </li>
          ))}
          <li>
            <span>Shipping</span>
            <span>{shipping === 0 ? 'Free' : money(shipping)}</span>
          </li>
          <li className="lines__total">
            <span>Total</span>
            <span>{money(subtotal + shipping)}</span>
          </li>
        </ul>

        {status.kind === 'error' && (
          <div className="inline-error" role="alert">
            <AlertTriangle size={16} />
            {status.message}. Your card was not charged.
          </div>
        )}

        <button className="btn btn--primary" onClick={placeOrder} disabled={status.kind === 'paying'}>
          {status.kind === 'paying' ? (
            <>
              <Loader2 className="spin" size={16} /> Processing…
            </>
          ) : (
            'Place order'
          )}
        </button>
      </div>
    </div>
  );
}
