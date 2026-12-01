import { useState } from 'react';
import { ArrowLeft, Check, Loader2, Minus, Plus, RotateCcw, SearchX, ShieldCheck, ShoppingCart, Truck } from 'lucide-react';
import { CATEGORY_LABEL, COLLECTIONS, FREE_SHIPPING_THRESHOLD, type CategoryId } from '../../data/shop';
import { addToCart, fetchProduct, fetchProducts, type ProductQuery } from '../api';
import { EmptyState, money, ProductCard, ProductGridSkeleton, RequestView, Stars, useFlash, WishButton } from '../components';
import { Link, navigate, type Route } from '../router';
import { actions } from '../store';
import { useRequest } from '../useRequest';
import { CollectionCard } from './Home';

const SORTS: { id: NonNullable<ProductQuery['sort']>; label: string }[] = [
  { id: 'featured', label: 'Featured' },
  { id: 'price-asc', label: 'Price: low to high' },
  { id: 'price-desc', label: 'Price: high to low' },
  { id: 'rating', label: 'Top rated' },
];

const isCategory = (v: string | undefined | null): v is CategoryId => !!v && v in CATEGORY_LABEL;

/** /products, /products?q=…, /collections/:id */
export function ProductList({ route }: { route: Route }) {
  const fromPath = route.segments[0] === 'collections' ? route.segments[1] : route.query.get('category');
  const category = isCategory(fromPath) ? fromPath : undefined;
  const q = route.query.get('q') ?? undefined;
  const sort = (route.query.get('sort') as ProductQuery['sort']) ?? 'featured';

  const { state, reload } = useRequest(() => fetchProducts({ category, q, sort }), `${category}|${q}|${sort}`);
  const collection = COLLECTIONS.find((c) => c.id === category);

  const withParam = (key: string, value: string | null) => {
    const params = new URLSearchParams(route.query);
    if (value) params.set(key, value);
    else params.delete(key);
    const s = params.toString();
    return `${route.path}${s ? `?${s}` : ''}`;
  };

  return (
    <section className="section">
      {collection ? (
        <div
          className="banner"
          style={{ backgroundImage: `url(${collection.image})`, backgroundPosition: collection.focus }}
        >
          <div>
            <span className="eyebrow">Collection</span>
            <h1>{collection.title}</h1>
            <p>{collection.blurb}</p>
          </div>
        </div>
      ) : (
        <h1 className="page-title">{q ? `Results for “${q}”` : 'All products'}</h1>
      )}

      <div className="filters">
        <div className="chips" role="list">
          <Link to={q ? `/products?q=${encodeURIComponent(q)}` : '/products'} className={`chip${!category ? ' is-active' : ''}`}>
            All
          </Link>
          {(Object.keys(CATEGORY_LABEL) as CategoryId[]).map((id) => (
            <Link
              key={id}
              to={q ? `/products?category=${id}&q=${encodeURIComponent(q)}` : `/collections/${id}`}
              className={`chip${category === id ? ' is-active' : ''}`}
            >
              {CATEGORY_LABEL[id]}
            </Link>
          ))}
        </div>
        <label className="sort">
          Sort by
          <select value={sort} onChange={(e) => navigate(withParam('sort', e.target.value === 'featured' ? null : e.target.value))}>
            {SORTS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <RequestView state={state} onRetry={reload} loading={<ProductGridSkeleton count={8} />}>
        {(products) =>
          products.length === 0 ? (
            <EmptyState
              icon={<SearchX size={26} />}
              title="No products found"
              text={q ? `Nothing matches “${q}”. Try a different search.` : 'This collection is empty right now.'}
              action={
                <Link to="/products" className="btn btn--outline">
                  Browse all products
                </Link>
              }
            />
          ) : (
            <>
              <p className="muted result-count">{products.length} products</p>
              <ul className="pgrid">
                {products.map((p) => (
                  <ProductCard key={p.id} product={p} />
                ))}
              </ul>
            </>
          )
        }
      </RequestView>
    </section>
  );
}

export function Collections() {
  return (
    <section className="section">
      <h1 className="page-title">Collections</h1>
      <div className="collections collections--stack">
        {COLLECTIONS.map((c) => (
          <CollectionCard key={c.id} id={c.id} />
        ))}
      </div>
    </section>
  );
}

/** /product/:slug */
export function ProductPage({ slug }: { slug: string }) {
  const { state, reload } = useRequest(() => fetchProduct(slug), slug);
  const [size, setSize] = useState<string | null>(null);
  const [qty, setQty] = useState(1);
  const [sizeError, setSizeError] = useState(false);
  const [added, flash] = useFlash(2200);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  return (
    <section className="section">
      <Link to="/products" className="back-link">
        <ArrowLeft size={16} /> All products
      </Link>
      <RequestView state={state} onRetry={reload}>
        {(p) => {
          const chosen = size ?? (p.sizes.length === 1 ? p.sizes[0] : null);
          const add = async () => {
            if (adding) return;
            if (!chosen) {
              setSizeError(true);
              return;
            }
            setAdding(true);
            setAddError(null);
            try {
              await addToCart();
              actions.addToCart(p.id, chosen, qty);
              flash();
            } catch (err) {
              setAddError(err instanceof Error ? err.message : 'We could not add this to your cart');
            } finally {
              setAdding(false);
            }
          };
          return (
            <div className="pdp">
              <div className="pdp__media">
                <img src={p.image} alt={p.name} />
                {p.badge && <span className={`badge badge--${p.badge.toLowerCase()}`}>{p.badge}</span>}
              </div>
              <div className="pdp__info">
                <Link to={`/collections/${p.category}`} className="eyebrow eyebrow--link">
                  {CATEGORY_LABEL[p.category]}
                </Link>
                <h1>{p.name}</h1>
                <Stars rating={p.rating} count={p.reviewCount} />
                <div className="pdp__price">
                  {money(p.price)}
                  {p.compareAt && <s className="muted">{money(p.compareAt)}</s>}
                </div>
                <p className="pdp__tagline">{p.tagline}</p>

                <div className="pdp__field">
                  <span className="label">
                    Colour: <strong>{p.color}</strong>
                  </span>
                </div>

                <div className="pdp__field">
                  <span className="label">Size</span>
                  <div className="sizes" role="radiogroup" aria-label="Size">
                    {p.sizes.map((s) => (
                      <button
                        key={s}
                        role="radio"
                        aria-checked={chosen === s}
                        className={`size${chosen === s ? ' is-active' : ''}`}
                        onClick={() => {
                          setSize(s);
                          setSizeError(false);
                        }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  {sizeError && <span className="field-error">Please choose a size.</span>}
                </div>

                <div className="pdp__buy">
                  <div className="qty" aria-label="Quantity">
                    <button onClick={() => setQty((n) => Math.max(1, n - 1))} aria-label="Decrease quantity">
                      <Minus size={15} />
                    </button>
                    <span>{qty}</span>
                    <button onClick={() => setQty((n) => Math.min(10, n + 1))} aria-label="Increase quantity">
                      <Plus size={15} />
                    </button>
                  </div>
                  <button className="btn btn--primary btn--lg grow" onClick={add} aria-disabled={adding}>
                    {adding ? <Loader2 className="spin" size={18} /> : added ? <Check size={18} /> : <ShoppingCart size={18} />}
                    {adding ? 'Adding…' : added ? 'Added to cart' : 'Add to cart'}
                  </button>
                  <WishButton productId={p.id} className="wish--lg" />
                </div>
                {addError && (
                  <p className="field-error" role="alert">
                    {addError}. Please try again.
                  </p>
                )}
                {added && (
                  <div className="added-bar">
                    <span>
                      {qty} × {p.name} ({chosen}) added.
                    </span>
                    <Link to="/cart" className="link-accent">
                      View cart
                    </Link>
                  </div>
                )}
                <p className={`stock${p.stock < 10 ? ' stock--low' : ''}`}>
                  {p.stock < 10 ? `Only ${p.stock} left in stock` : 'In stock — ships in 1–2 days'}
                </p>

                <ul className="perks">
                  <li>
                    <Truck size={18} /> Free shipping over {money(FREE_SHIPPING_THRESHOLD)}
                  </li>
                  <li>
                    <RotateCcw size={18} /> 30-day free returns
                  </li>
                  <li>
                    <ShieldCheck size={18} /> 2-year warranty
                  </li>
                </ul>

                <h2 className="pdp__h2">Details</h2>
                <p className="pdp__desc">{p.description}</p>
                <ul className="features">
                  {p.features.map((f) => (
                    <li key={f}>
                      <Check size={15} strokeWidth={2.2} /> {f}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          );
        }}
      </RequestView>
    </section>
  );
}

const GUIDES = [
  {
    title: 'How to choose your first all-mountain ski',
    text: 'Waist width, rocker profiles and length — what actually matters when you buy your first pair.',
    image: '/shop/collection-ski.webp',
    to: '/collections/ski',
    tag: 'Gear guide',
  },
  {
    title: 'The layering system, explained',
    text: 'Base, mid and shell: how to stay warm on the chairlift and dry on the climb.',
    image: '/shop/hero-2.webp',
    to: '/collections/outerwear',
    tag: 'Know-how',
  },
  {
    title: 'Five sunset runs worth the last lift',
    text: 'Our team’s favourite late-afternoon descents across the Alps.',
    image: '/shop/hero-3.webp',
    to: '/products',
    tag: 'Stories',
  },
  {
    title: 'Helmet and goggle fit check',
    text: 'No gaper gap: a two-minute check to make sure your helmet and goggles work together.',
    image: '/shop/collection-accessories.webp',
    to: '/collections/accessories',
    tag: 'Gear guide',
  },
];

export function Explore() {
  return (
    <section className="section">
      <h1 className="page-title">Explore</h1>
      <p className="lead muted">Guides, stories and know-how from the WinterGear team.</p>
      <ul className="guides">
        {GUIDES.map((g) => (
          <li key={g.title}>
            <Link to={g.to} className="guide">
              <div className="guide__img" style={{ backgroundImage: `url(${g.image})` }} />
              <div className="guide__body">
                <span className="eyebrow">{g.tag}</span>
                <h2>{g.title}</h2>
                <p className="muted">{g.text}</p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
