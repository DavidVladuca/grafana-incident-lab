import { useEffect, useState } from 'react';
import { CreditCard, ShoppingBag, ShoppingCart, Store } from 'lucide-react';
import { Home } from './pages/Home';
import { Checkout } from './pages/Checkout';
import { Payments } from './pages/Payments';

// Hash routing keeps the shop a single static page, so it works inside an iframe
// with no dev-server rewrites: shop.html#/checkout
function useRoute() {
  const read = () => window.location.hash.replace(/^#/, '') || '/';
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onChange = () => setRoute(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

const NAV = [
  { href: '#/', path: '/', label: 'Shop', Icon: ShoppingBag },
  { href: '#/checkout', path: '/checkout', label: 'Checkout', Icon: ShoppingCart },
  { href: '#/payments', path: '/payments', label: 'Payments', Icon: CreditCard },
];

export default function ShopApp() {
  const route = useRoute();

  return (
    <div className="shop">
      <header className="shop-header">
        <a className="shop-brand" href="#/">
          <Store size={22} strokeWidth={1.8} />
          SomeShop
        </a>
        <nav className="shop-nav">
          {NAV.map(({ href, path, label, Icon }) => (
            <a key={path} href={href} className={route === path ? 'is-active' : undefined}>
              <Icon size={16} strokeWidth={1.8} />
              {label}
            </a>
          ))}
        </nav>
      </header>

      <main className="shop-main">
        {route === '/checkout' ? <Checkout /> : route === '/payments' ? <Payments /> : <Home />}
      </main>

      <footer className="shop-footer">© SomeShop — a fictional store for the Incident Lab</footer>
    </div>
  );
}
