import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { COLLECTIONS, HERO_SLIDES } from '../../data/shop';
import { fetchProducts } from '../api';
import { ProductCard, ProductGridSkeleton, RequestView } from '../components';
import { Link } from '../router';
import { useRequest } from '../useRequest';

function Hero() {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const t = window.setTimeout(() => setIndex((i) => (i + 1) % HERO_SLIDES.length), 6500);
    return () => window.clearTimeout(t);
  }, [index, paused]);

  return (
    <section
      className="hero"
      aria-roledescription="carousel"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {HERO_SLIDES.map((slide, i) => (
        <div
          key={slide.title}
          className={`hero__slide${i === index ? ' is-active' : ''}`}
          aria-hidden={i !== index}
          style={{ backgroundImage: `url(${slide.image})` }}
        >
          <div className="hero__copy">
            <span className="eyebrow">{slide.eyebrow}</span>
            <h1>{slide.title}</h1>
            <p>{slide.text}</p>
            <Link to={slide.href} className="btn btn--primary btn--lg" tabIndex={i === index ? 0 : -1}>
              {slide.cta}
              <ArrowRight size={18} strokeWidth={2} />
            </Link>
          </div>
        </div>
      ))}
      <div className="hero__dots" role="tablist">
        {HERO_SLIDES.map((slide, i) => (
          <button
            key={slide.title}
            role="tab"
            aria-selected={i === index}
            aria-label={`Slide ${i + 1}: ${slide.title}`}
            className={i === index ? 'is-active' : undefined}
            onClick={() => setIndex(i)}
          />
        ))}
      </div>
    </section>
  );
}

export function CollectionCard({ id }: { id: (typeof COLLECTIONS)[number]['id'] }) {
  const c = COLLECTIONS.find((x) => x.id === id)!;
  return (
    <Link to={`/collections/${c.id}`} className="ccard">
      <div className="ccard__copy">
        <h2>{c.title}</h2>
        <p>{c.blurb}</p>
        <span className="link-accent">
          {c.cta} <ArrowRight size={17} strokeWidth={2} />
        </span>
      </div>
      <div className="ccard__media" style={{ backgroundImage: `url(${c.image})` }} />
    </Link>
  );
}

export function Home() {
  const { state, reload } = useRequest(() => fetchProducts({ featured: true }));

  return (
    <>
      <Hero />

      <section className="collections">
        <CollectionCard id="ski" />
        <CollectionCard id="outerwear" />
      </section>

      <section className="section">
        <div className="section__head">
          <h2 className="section-title">Featured products</h2>
          <Link to="/products" className="link-accent">
            View all products <ArrowRight size={17} strokeWidth={2} />
          </Link>
        </div>
        <RequestView state={state} onRetry={reload} loading={<ProductGridSkeleton />}>
          {(products) => (
            <ul className="pgrid pgrid--row">
              {products.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </ul>
          )}
        </RequestView>
      </section>
    </>
  );
}
