import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CreditCard,
  ExternalLink,
  FileWarning,
  Globe,
  Lock,
  Maximize2,
  Minimize2,
  MountainSnow,
  Plus,
  RotateCw,
  ShoppingCart,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Incident, ProblemNode } from '../data/incidents';
import { ReportIssue } from './ReportIssue';

// Shop tabs host the fake shop (shop.html) in an iframe. The shop reports its hash
// route + title via postMessage so the URL bar and tab title follow along.
// Lab tabs ("Report issue", "New Tab") are rendered by the lab itself, never by the shop.
const SHOP_ORIGIN = 'https://www.wintergear.com';
const SHOP_MSG = 'wintergear:location';
const SHOP_OPEN_MSG = 'wintergear:open';

type TabKind = 'shop' | 'blank' | 'report';

interface BrowserTab {
  id: number;
  kind: TabKind;
  /** Shop tabs only: visited shop paths. null for lab tabs. */
  history: string[] | null;
  index: number;
  title: string;
  /** Lab tabs only: address shown in the URL bar. */
  url: string;
  /** Path the iframe was (re)loaded with. Changing it, or `loadKey`, reloads the frame. */
  loadPath: string;
  loadKey: number;
}

const shopTab = (id: number, path: string, title: string): BrowserTab => ({
  id,
  kind: 'shop',
  history: [path],
  index: 0,
  title,
  url: '',
  loadPath: path,
  loadKey: 0,
});

const labTab = (id: number, kind: 'blank' | 'report', title: string, url = ''): BrowserTab => ({
  id,
  kind,
  history: null,
  index: 0,
  title,
  url,
  loadPath: '/',
  loadKey: 0,
});

const initialTabs: BrowserTab[] = [
  shopTab(1, '/', 'WinterGear'),
  shopTab(2, '/checkout', 'Checkout · WinterGear'),
  shopTab(3, '/payments', 'Payments · WinterGear'),
];

const currentPath = (tab: BrowserTab) => (tab.history ? tab.history[tab.index] : null);
const displayUrl = (path: string) => SHOP_ORIGIN + (path === '/' ? '' : path);
/** What the URL bar shows for a tab ('' for a blank tab). */
const tabAddress = (tab: BrowserTab) => {
  const path = currentPath(tab);
  return path !== null ? displayUrl(path) : tab.url;
};

function iconFor(tab: BrowserTab): LucideIcon {
  if (tab.kind === 'report') return FileWarning;
  const path = currentPath(tab);
  if (path === null) return Globe;
  if (/^\/(checkout|cart)/.test(path)) return ShoppingCart;
  if (/^\/(payments|order)/.test(path)) return CreditCard;
  return MountainSnow;
}

/** Turn whatever was typed in the URL bar into a shop path. */
function parseAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const m = /^(?:https?:\/\/)?(?:www\.)?wintergear\.com(\/.*)?$/i.exec(text);
  if (m) return m[1] || '/';
  if (text.startsWith('/')) return text;
  return `/products?q=${encodeURIComponent(text)}`;
}

interface BrowserPanelProps {
  incident: Incident;
  problems: ProblemNode[];
  /** Changes every time "Report issue" is pressed: opens (or focuses) the report tab. */
  reportRequest: number;
  reportedProblemId: string | null;
  onSubmitReport: (problemId: string) => void;
}

export function BrowserPanel({
  incident,
  problems,
  reportRequest,
  reportedProblemId,
  onSubmitReport,
}: BrowserPanelProps) {
  const [tabs, setTabs] = useState<BrowserTab[]>(initialTabs);
  const [activeId, setActiveId] = useState<number | null>(1);
  const nextId = useRef(initialTabs.length + 1);
  const frames = useRef(new Map<number, HTMLIFrameElement>());
  // Paths we navigated a frame to ourselves (back/forward), so the echo isn't pushed as a new entry.
  const expected = useRef(new Map<number, string>());
  const [address, setAddress] = useState<string | null>(null); // non-null while editing
  const browserRef = useRef<HTMLDivElement>(null);
  // Real browser fullscreen when available; otherwise the browser just fills the app window.
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  const isShop = activeTab?.kind === 'shop';
  const activeAddress = activeTab ? tabAddress(activeTab) : '';

  const updateTab = (id: number, update: (t: BrowserTab) => BrowserTab) =>
    setTabs((prev) => prev.map((t) => (t.id === id ? update(t) : t)));

  const openTab = useCallback((path: string | null, focus = true) => {
    const id = nextId.current++;
    const tab = path ? shopTab(id, path, 'WinterGear') : labTab(id, 'blank', 'New Tab');
    setTabs((prev) => [...prev, tab]);
    if (focus) setActiveId(id);
  }, []);

  // Open the "Report issue" tab, or bring it to the front if it's already open.
  useEffect(() => {
    if (reportRequest === 0) return;
    const existing = tabs.find((t) => t.kind === 'report');
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    const tab = labTab(nextId.current++, 'report', 'Report issue', `https://incidents.wintergear.com/report/${incident.id}`);
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
    // Only react to new requests, not to tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportRequest]);

  // Keep `fullscreen` in sync when the user leaves with Esc, and let Esc close the fallback view.
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === browserRef.current);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setExpanded(false);
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const toggleFullscreen = async () => {
    if (fullscreen) return void document.exitFullscreen();
    if (expanded) return setExpanded(false);
    try {
      await browserRef.current?.requestFullscreen();
    } catch {
      setExpanded(true); // fullscreen blocked (e.g. embedded preview): fill the window instead
    }
  };
  const isFull = fullscreen || expanded;

  // Messages from shop frames.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin || typeof e.data !== 'object' || !e.data) return;
      const id = [...frames.current].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (id === undefined) return;

      if (e.data.type === SHOP_MSG && typeof e.data.path === 'string') {
        const path: string = e.data.path;
        const title: string = e.data.title ?? 'WinterGear';
        const wasExpected = expected.current.get(id) === path;
        expected.current.delete(id);
        updateTab(id, (t) => {
          if (!t.history) return t;
          if (wasExpected || t.history[t.index] === path) return { ...t, title };
          const history = [...t.history.slice(0, t.index + 1), path];
          return { ...t, title, history, index: history.length - 1 };
        });
      } else if (e.data.type === SHOP_OPEN_MSG && typeof e.data.path === 'string') {
        openTab(e.data.path, false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [openTab]);

  const closeTab = (id: number) => {
    const index = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    frames.current.delete(id);
    setTabs(remaining);
    if (id === activeId) {
      const neighbour = remaining[Math.min(index, remaining.length - 1)];
      setActiveId(neighbour ? neighbour.id : null);
    }
  };

  /** Point a tab's frame at `path` without the shop treating it as a new navigation. */
  const goTo = (tab: BrowserTab, path: string) => {
    const frame = frames.current.get(tab.id);
    if (frame?.contentWindow) {
      expected.current.set(tab.id, path);
      frame.contentWindow.location.replace(`/shop.html#${path}`);
    }
  };

  const step = (delta: -1 | 1) => {
    if (!activeTab?.history) return;
    const index = activeTab.index + delta;
    if (index < 0 || index >= activeTab.history.length) return;
    goTo(activeTab, activeTab.history[index]);
    updateTab(activeTab.id, (t) => ({ ...t, index }));
  };

  const reload = () => {
    if (!activeTab?.history) return;
    updateTab(activeTab.id, (t) => ({ ...t, loadPath: t.history![t.index], loadKey: t.loadKey + 1 }));
  };

  const submitAddress = (e: FormEvent) => {
    e.preventDefault();
    const path = address === null ? null : parseAddress(address);
    setAddress(null);
    (document.activeElement as HTMLElement | null)?.blur();
    if (!path) return;
    if (!activeTab) return openTab(path);
    if (activeTab.kind === 'report') return; // lab page: address is read-only
    if (activeTab.kind === 'blank') {
      updateTab(activeTab.id, () => shopTab(activeTab.id, path, 'WinterGear'));
      return;
    }
    // Let the shop report the change so it lands in this tab's history.
    frames.current.get(activeTab.id)?.contentWindow?.location.assign(`/shop.html#${path}`);
  };

  return (
    <section className="browser-area">
      <div ref={browserRef} className={`browser${expanded ? ' browser--expanded' : ''}`}>
        <div className="tabstrip">
          <div className="tabstrip__dots" aria-hidden="true">
            <span className="tabstrip__dot" style={{ background: '#f45d57' }} />
            <span className="tabstrip__dot" style={{ background: '#ebbb19' }} />
            <span className="tabstrip__dot" style={{ background: '#31be4d' }} />
          </div>

          <div className="tabstrip__tabs" role="tablist">
            {tabs.map((tab) => {
              const Icon = iconFor(tab);
              const active = tab.id === activeId;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={active}
                  className={`tab${active ? ' tab--active' : ''}`}
                  onClick={() => {
                    setActiveId(tab.id);
                    setAddress(null);
                  }}
                  onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
                  title={tab.title}
                >
                  <Icon className="tab__icon" size={19} strokeWidth={1.6} />
                  <span className="tab__title">{tab.title}</span>
                  <button
                    className="tab__close"
                    aria-label={`Close ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    <X size={16} strokeWidth={1.75} />
                  </button>
                </div>
              );
            })}
          </div>

          <span className="tabstrip__sep" />
          <button className="tabstrip__new" aria-label="New tab" onClick={() => openTab(null)}>
            <Plus size={21} strokeWidth={1.6} />
          </button>
        </div>

        <div className="toolbar">
          <button
            className="toolbar__btn"
            aria-label="Back"
            disabled={!isShop || activeTab.index === 0}
            onClick={() => step(-1)}
          >
            <ArrowLeft size={20} strokeWidth={1.6} />
          </button>
          <button
            className="toolbar__btn"
            aria-label="Forward"
            disabled={!isShop || activeTab.index >= (activeTab.history?.length ?? 1) - 1}
            onClick={() => step(1)}
          >
            <ArrowRight size={20} strokeWidth={1.6} />
          </button>
          <button className="toolbar__btn toolbar__btn--reload" aria-label="Reload" disabled={!isShop} onClick={reload}>
            <RotateCw size={19} strokeWidth={1.75} />
          </button>

          <form className="urlbar" onSubmit={submitAddress}>
            {activeAddress ? (
              <Lock className="urlbar__lock" size={17} strokeWidth={1.75} />
            ) : (
              <Globe className="urlbar__lock" size={17} strokeWidth={1.75} />
            )}
            <input
              className="urlbar__text"
              aria-label="Address"
              spellCheck={false}
              placeholder="Search or enter address"
              readOnly={activeTab?.kind === 'report'}
              value={address ?? activeAddress}
              onFocus={(e) => {
                setAddress(e.target.value);
                e.target.select();
              }}
              onChange={(e) => setAddress(e.target.value)}
              onBlur={() => setAddress(null)}
              onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
            />
            <button
              type="button"
              className="urlbar__ext"
              aria-label="Open page in a new window"
              disabled={!isShop}
              onClick={() => isShop && window.open(`/shop.html#${currentPath(activeTab)}`, '_blank')}
            >
              <ExternalLink size={19} strokeWidth={1.6} />
            </button>
          </form>
          <button
            className="toolbar__btn toolbar__btn--full"
            aria-label={isFull ? 'Exit full screen' : 'Full screen'}
            title={isFull ? 'Exit full screen (Esc)' : 'Full screen'}
            aria-pressed={isFull}
            onClick={toggleFullscreen}
          >
            {isFull ? <Minimize2 size={16} strokeWidth={1.75} /> : <Maximize2 size={16} strokeWidth={1.75} />}
          </button>
        </div>

        <div className="viewport">
          {/* One frame per shop tab, kept mounted so each tab keeps its page and scroll. */}
          {tabs.map(
            (tab) =>
              tab.kind === 'shop' && (
                <iframe
                  key={`${tab.id}-${tab.loadKey}`}
                  ref={(el) => {
                    if (el) frames.current.set(tab.id, el);
                  }}
                  title={tab.title}
                  src={`/shop.html#${tab.loadPath}`}
                  className="viewport__frame"
                  hidden={tab.id !== activeId}
                />
              ),
          )}
          {activeTab?.kind === 'report' ? (
            <ReportIssue
              incident={incident}
              problems={problems}
              submittedId={reportedProblemId}
              onSubmit={onSubmitReport}
            />
          ) : (
            !isShop && (
              <div className="viewport__blank">
                <span className="viewport__blank-title">{activeTab ? 'New Tab' : 'No tabs open'}</span>
                <span>
                  {activeTab ? 'Type wintergear.com or a search in the address bar.' : 'Open a new tab to keep exploring WinterGear.'}
                </span>
                <button
                  className="viewport__blank-btn"
                  onClick={() =>
                    activeTab ? updateTab(activeTab.id, () => shopTab(activeTab.id, '/', 'WinterGear')) : openTab('/')
                  }
                >
                  <MountainSnow size={16} strokeWidth={1.75} />
                  Open WinterGear
                </button>
              </div>
            )
          )}
        </div>
      </div>
    </section>
  );
}
