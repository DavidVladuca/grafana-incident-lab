// Hash routing keeps the shop a single static page, so it works inside an iframe
// with no dev-server rewrites: shop.html#/product/summit-ski-jacket
import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

export interface Route {
  /** Full path incl. query, e.g. "/products?q=ski" */
  href: string;
  path: string;
  segments: string[];
  query: URLSearchParams;
}

function readRoute(): Route {
  const href = window.location.hash.replace(/^#/, '') || '/';
  const [path, search = ''] = href.split('?');
  return { href, path, segments: path.split('/').filter(Boolean), query: new URLSearchParams(search) };
}

export function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onChange = () => {
      setRoute(readRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(to: string) {
  window.location.hash = to;
}

/** Shop link. Ctrl/Cmd/middle-click asks the lab browser to open it in a new tab. */
export function Link({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      openInNewTab(to);
    }
  };
  const aux = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      openInNewTab(to);
    }
  };
  return <a href={`#${to}`} onClick={handle} onAuxClick={aux} {...rest} />;
}

// ---- lab <-> shop messaging ------------------------------------------------

export const SHOP_MSG = 'wintergear:location';
export const SHOP_OPEN_MSG = 'wintergear:open';

function openInNewTab(path: string) {
  if (window.parent !== window) window.parent.postMessage({ type: SHOP_OPEN_MSG, path }, window.location.origin);
  else window.open(`#${path}`, '_blank');
}

/** Tell the lab browser which page we're on so it can update its URL bar and tab title. */
export function useReportLocation(route: Route, title: string) {
  useEffect(() => {
    document.title = title;
    if (window.parent !== window) {
      window.parent.postMessage({ type: SHOP_MSG, path: route.href, title }, window.location.origin);
    }
  }, [route.href, title]);
}
