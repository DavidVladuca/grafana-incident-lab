import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, Heart, Search, ShoppingCart, User } from 'lucide-react';
import { CATEGORY_LABEL, PRODUCTS, type CategoryId } from '../data/shop';
import { Logo } from './components';
import { Link, navigate, useReportLocation, useRoute, type Route } from './router';
import { cartCount, useShop } from './store';
import { Home } from './pages/Home';
import { Collections, Explore, ProductList, ProductPage } from './pages/Catalog';
import { Cart, Checkout } from './pages/Checkout';
import { OrderConfirmation, Payments } from './pages/Payments';
import { Account, NotFound, Wishlist } from './pages/Account';

function resolve(route: Route): { title: string; page: JSX.Element } {
  const [first, second] = route.segments;
  switch (first) {
    case undefined:
      return { title: 'WinterGear', page: <Home /> };
    case 'products':
      return { title: route.query.get('q') ? `Search: ${route.query.get('q')}` : 'All products', page: <ProductList route={route} /> };
    case 'collections':
      if (second && second in CATEGORY_LABEL)
        return { title: CATEGORY_LABEL[second as CategoryId], page: <ProductList route={route} /> };
      return second ? { title: 'Not found', page: <NotFound /> } : { title: 'Collections', page: <Collections /> };
    case 'explore':
      return { title: 'Explore', page: <Explore /> };
    case 'product':
      return {
        title: PRODUCTS.find((p) => p.slug === second)?.name ?? 'Product',
        page: <ProductPage key={second} slug={second ?? ''} />,
      };
    case 'cart':
      return { title: 'Cart', page: <Cart /> };
    case 'checkout':
      return { title: 'Checkout', page: <Checkout /> };
    case 'payments':
      return { title: 'Payments', page: <Payments /> };
    case 'order':
      return { title: 'Order confirmed', page: <OrderConfirmation id={second ?? ''} /> };
    case 'account':
      return { title: 'Account', page: <Account /> };
    case 'wishlist':
      return { title: 'Wishlist', page: <Wishlist /> };
    default:
      return { title: 'Not found', page: <NotFound /> };
  }
}

function ShopMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  return (
    <div className="menu" ref={ref}>
      <button className="nav-link" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        Shop <ChevronDown size={17} strokeWidth={2} className={open ? 'rot' : undefined} />
      </button>
      {open && (
        <div className="menu__panel" role="menu" onClick={() => setOpen(false)}>
          <Link to="/products" role="menuitem">
            <strong>All products</strong>
            <span className="muted">Browse the full range</span>
          </Link>
          {(Object.keys(CATEGORY_LABEL) as CategoryId[]).map((id) => (
            <Link key={id} to={`/collections/${id}`} role="menuitem">
              <strong>{CATEGORY_LABEL[id]}</strong>
              <span className="muted">{PRODUCTS.filter((p) => p.category === id).length} products</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function SearchBox({ route }: { route: Route }) {
  const current = route.path === '/products' ? route.query.get('q') ?? '' : '';
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = value.trim();
    navigate(q ? `/products?q=${encodeURIComponent(q)}` : '/products');
  };

  return (
    <form className="search" role="search" onSubmit={submit}>
      <Search size={19} strokeWidth={1.8} />
      <input
        type="search"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search winter gear, apparel, and more"
        aria-label="Search products"
      />
    </form>
  );
}

export default function ShopApp() {
  const route = useRoute();
  const shop = useShop();
  const count = cartCount(shop);
  const { title, page } = resolve(route);
  useReportLocation(route, title === 'WinterGear' ? title : `${title} · WinterGear`);

  const active = (prefix: string) => (route.path.startsWith(prefix) ? ' is-active' : '');

  return (
    <div className="shop">
      <header className="shop-header">
        <Link to="/" className="brand" aria-label="WinterGear home">
          <Logo />
          WinterGear
        </Link>
        <nav className="nav">
          <ShopMenu />
          <Link to="/collections" className={`nav-link${active('/collections')}`}>
            Collections
          </Link>
          <Link to="/explore" className={`nav-link${active('/explore')}`}>
            Explore
          </Link>
        </nav>
        <SearchBox route={route} />
        <div className="header-icons">
          <Link to="/wishlist" className="icon-link" aria-label={`Wishlist (${shop.wishlist.length})`}>
            <Heart size={23} strokeWidth={1.7} />
            {shop.wishlist.length > 0 && <span className="count count--dot" />}
          </Link>
          <Link to="/cart" className="icon-link" aria-label={`Cart (${count} items)`}>
            <ShoppingCart size={23} strokeWidth={1.7} />
            {count > 0 && <span className="count">{count}</span>}
          </Link>
          <Link to="/account" className="icon-link" aria-label="Account">
            <User size={23} strokeWidth={1.7} />
          </Link>
        </div>
      </header>

      <main className="shop-main">{page}</main>

      <footer className="shop-footer">
        <div className="shop-footer__inner">
          <div>
            <Link to="/" className="brand brand--sm">
              <Logo /> WinterGear
            </Link>
            <p className="muted">Gear for every day on the mountain. A fictional store for the Incident Lab.</p>
          </div>
          <div>
            <strong>Shop</strong>
            <Link to="/collections/ski">Ski & Snowboard</Link>
            <Link to="/collections/outerwear">Outerwear</Link>
            <Link to="/collections/accessories">Accessories</Link>
          </div>
          <div>
            <strong>Help</strong>
            <Link to="/account">Orders</Link>
            <Link to="/cart">Cart</Link>
            <Link to="/explore">Guides</Link>
          </div>
        </div>
        <p className="shop-footer__legal muted">© 2026 WinterGear · Free shipping over €200 · 30-day returns</p>
      </footer>
    </div>
  );
}
