import { CreditCard } from 'lucide-react';
import { fetchPayments } from '../api';
import { RequestView, money } from '../components';
import { useRequest } from '../useRequest';

export function Payments() {
  const { state, reload } = useRequest(fetchPayments);

  return (
    <div className="checkout">
      <h1 className="section-title">Payments</h1>

      <div className="panel panel--card">
        <CreditCard size={22} strokeWidth={1.6} />
        <div>
          <strong>Visa ending 4242</strong>
          <span className="muted">Default payment method</span>
        </div>
      </div>

      <h2 className="section-title section-title--sm">Order history</h2>
      <RequestView state={state} onRetry={reload}>
        {(payments) => (
          <div className="panel">
            <ul className="lines">
              {payments.map((p) => (
                <li key={p.id}>
                  <span>
                    {p.id} <span className="muted">· {p.date}</span>
                  </span>
                  <span>
                    {money(p.amount)} <span className={`pill pill--${p.status.toLowerCase()}`}>{p.status}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </RequestView>
    </div>
  );
}
