import { Package } from 'lucide-react';
import { fetchProducts } from '../api';
import { RequestView, money } from '../components';
import { useRequest } from '../useRequest';

export function Home() {
  const { state, reload } = useRequest(fetchProducts);

  return (
    <>
      <section className="hero">
        <h1>Everyday gear, delivered.</h1>
        <p>Free shipping on orders over $75.</p>
      </section>

      <h2 className="section-title">Featured products</h2>
      <RequestView state={state} onRetry={reload}>
        {(products) => (
          <ul className="grid">
            {products.map((p) => (
              <li key={p.id} className="card">
                <div
                  className="card__img"
                  style={{ background: `linear-gradient(135deg, hsl(${p.hue} 70% 82%), hsl(${p.hue} 60% 66%))` }}
                >
                  <Package size={40} strokeWidth={1.4} color={`hsl(${p.hue} 40% 28%)`} />
                </div>
                <div className="card__body">
                  <span className="card__tag">{p.tag}</span>
                  <span className="card__name">{p.name}</span>
                  <span className="card__price">{money(p.price)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </RequestView>
    </>
  );
}
