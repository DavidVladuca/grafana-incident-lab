import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  CreditCard,
  ExternalLink,
  FileWarning,
  Globe,
  Lock,
  Plus,
  RotateCw,
  ShoppingCart,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { Incident, ProblemNode } from '../data/incidents';
import { ReportIssue } from './ReportIssue';

type TabKind = 'shop' | 'checkout' | 'payments' | 'blank' | 'report';

interface BrowserTab {
  id: number;
  kind: TabKind;
  title: string;
  url: string;
}

const TAB_ICONS: Record<TabKind, LucideIcon> = {
  shop: Box,
  checkout: ShoppingCart,
  payments: CreditCard,
  blank: Globe,
  report: FileWarning,
};

const PLACEHOLDER_SRC = '/someshop-placeholder.png';

const initialTabs: BrowserTab[] = [
  { id: 1, kind: 'shop', title: 'SomeShop', url: 'https://www.someshop.com' },
  { id: 2, kind: 'checkout', title: 'Checkout', url: 'https://www.someshop.com/checkout' },
  { id: 3, kind: 'payments', title: 'Payments', url: 'https://www.someshop.com/payments' },
];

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

  const activeTab = tabs.find((t) => t.id === activeId) ?? null;

  const addTab = () => {
    const tab: BrowserTab = { id: nextId.current++, kind: 'blank', title: 'New Tab', url: '' };
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
  };

  // Open the "Report issue" tab, or bring it to the front if it's already open.
  useEffect(() => {
    if (reportRequest === 0) return;
    const existing = tabs.find((t) => t.kind === 'report');
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    const tab: BrowserTab = {
      id: nextId.current++,
      kind: 'report',
      title: 'Report issue',
      url: `https://incidents.someshop.com/report/${incident.id}`,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveId(tab.id);
    // Only react to new requests, not to tab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportRequest]);

  const closeTab = (id: number) => {
    const index = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    setTabs(remaining);
    if (id === activeId) {
      const neighbour = remaining[Math.min(index, remaining.length - 1)];
      setActiveId(neighbour ? neighbour.id : null);
    }
  };

  return (
    <section className="browser-area">
      <div className="browser">
        <div className="tabstrip">
          <div className="tabstrip__dots" aria-hidden="true">
            <span className="tabstrip__dot" style={{ background: '#f45d57' }} />
            <span className="tabstrip__dot" style={{ background: '#ebbb19' }} />
            <span className="tabstrip__dot" style={{ background: '#31be4d' }} />
          </div>

          <div className="tabstrip__tabs" role="tablist">
            {tabs.map((tab) => {
              const Icon = TAB_ICONS[tab.kind];
              const active = tab.id === activeId;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={active}
                  className={`tab${active ? ' tab--active' : ''}`}
                  onClick={() => setActiveId(tab.id)}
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
          <button className="tabstrip__new" aria-label="New tab" onClick={addTab}>
            <Plus size={21} strokeWidth={1.6} />
          </button>
        </div>

        <div className="toolbar">
          <button className="toolbar__btn" aria-label="Back" disabled>
            <ArrowLeft size={20} strokeWidth={1.6} />
          </button>
          <button className="toolbar__btn" aria-label="Forward" disabled>
            <ArrowRight size={20} strokeWidth={1.6} />
          </button>
          <button className="toolbar__btn toolbar__btn--reload" aria-label="Reload" disabled={!activeTab}>
            <RotateCw size={19} strokeWidth={1.75} />
          </button>

          <div className="urlbar">
            {activeTab?.url ? (
              <Lock className="urlbar__lock" size={17} strokeWidth={1.75} />
            ) : (
              <Globe className="urlbar__lock" size={17} strokeWidth={1.75} />
            )}
            <span className={`urlbar__text${activeTab?.url ? '' : ' urlbar__text--empty'}`}>
              {activeTab?.url || 'Search or enter address'}
            </span>
            <ExternalLink className="urlbar__ext" size={19} strokeWidth={1.6} />
          </div>
        </div>

        <div className="viewport">
          {activeTab?.kind === 'report' ? (
            <ReportIssue
              incident={incident}
              problems={problems}
              submittedId={reportedProblemId}
              onSubmit={onSubmitReport}
            />
          ) : activeTab && activeTab.kind !== 'blank' ? (
            <img
              className="viewport__img"
              src={PLACEHOLDER_SRC}
              alt={`${activeTab.title} page placeholder`}
              draggable={false}
            />
          ) : (
            <div className="viewport__blank">
              <span className="viewport__blank-title">{activeTab ? 'New Tab' : 'No tabs open'}</span>
              <span>{activeTab ? 'Nothing loaded yet.' : 'Open a new tab to keep exploring SomeShop.'}</span>
              {!activeTab && (
                <button className="viewport__blank-btn" onClick={addTab}>
                  <Plus size={16} strokeWidth={1.75} />
                  New tab
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
