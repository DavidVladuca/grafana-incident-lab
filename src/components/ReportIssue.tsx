import { useEffect, useRef, useState } from 'react';
import { ChevronRight, CircleAlert, CircleCheck, CircleX, Folder, FolderOpen } from 'lucide-react';
import { catalogDescriptions } from '../data/catalog';
import type { FeedbackEntry, PlayerVerdict } from '../sim/api-types';

export interface ReportIssueProps {
  incidentNumber: number;
  incidentTitle: string;
  /** The diagnosis catalog from the controller: category → entries. */
  catalog: Record<string, string[]>;
  diagnosis: { attempts: number; solved: boolean; feedback: FeedbackEntry[] };
  /** Submits one diagnosis to the controller. */
  onSubmit: (name: string) => Promise<unknown>;
}

const VERDICT_TITLE: Record<PlayerVerdict, string> = {
  primary: 'Root cause found',
  'real-not-root': 'Real, but not the root cause',
  wrong: 'Not supported by the telemetry',
};

function VerdictIcon({ verdict }: { verdict: PlayerVerdict }) {
  if (verdict === 'primary') return <CircleCheck className="report__verdict-icon" size={20} strokeWidth={1.75} />;
  if (verdict === 'real-not-root') return <CircleAlert className="report__verdict-icon" size={20} strokeWidth={1.75} />;
  return <CircleX className="report__verdict-icon" size={20} strokeWidth={1.75} />;
}

export function ReportIssue({ incidentNumber, incidentTitle, catalog, diagnosis, onSubmit }: ReportIssueProps) {
  const categories = Object.entries(catalog);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(Object.keys(catalog)));
  const [selected, setSelected] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const latest = diagnosis.feedback[diagnosis.feedback.length - 1] ?? null;
  // Bring the verdict into view after each submission (the list of problems is long).
  const verdictRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (diagnosis.feedback.length > 0) verdictRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [diagnosis.feedback.length]);
  const earlier = diagnosis.feedback.slice(0, -1).reverse();

  const submit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(selected);
      setSelected(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="report">
      <div className="report__inner">
        <header className="report__header">
          <h2 className="report__title">Report issue</h2>
          <p className="report__subtitle">
            Incident {incidentNumber} — {incidentTitle}
          </p>
        </header>

        {latest && (
          <div ref={verdictRef} className={`report__verdict report__verdict--${latest.verdict}`} role="status">
            <VerdictIcon verdict={latest.verdict} />
            <div>
              <p className="report__verdict-title">
                {VERDICT_TITLE[latest.verdict]}: <strong>{latest.diagnosis}</strong>
              </p>
              <p className="report__verdict-text">{latest.message}</p>
              <p className="report__verdict-meta">{diagnosis.attempts === 1 ? '1 attempt' : `${diagnosis.attempts} attempts`} so far</p>
            </div>
          </div>
        )}

        {diagnosis.solved ? (
          <div className="report__done" role="status">
            <CircleCheck className="report__done-icon" size={20} strokeWidth={1.75} />
            <div>
              <p className="report__done-title">Report accepted</p>
              <p className="report__done-text">Choose a remediation action in the Repairing panel below.</p>
            </div>
          </div>
        ) : (
          <>
            <p className="report__lead">Select the problem you think is causing this incident. You can try as often as you need.</p>

            <ul className="ptree" role="tree" aria-label="Problems">
              {categories.map(([category, entries]) => {
                const open = expanded.has(category);
                return (
                  <li key={category} role="treeitem" aria-expanded={open} className="ptree__group">
                    <button className="ptree__category" onClick={() => toggle(category)}>
                      <ChevronRight className={`ptree__chevron${open ? ' ptree__chevron--open' : ''}`} size={14} />
                      {open ? <FolderOpen size={15} strokeWidth={1.6} /> : <Folder size={15} strokeWidth={1.6} />}
                      <span className="ptree__category-label">{category}</span>
                      <span className="ptree__count">{entries.length}</span>
                    </button>

                    {open && (
                      <ul role="group" className="ptree__children">
                        {entries.map((name) => {
                          const isSelected = name === selected;
                          const tried = diagnosis.feedback.find((f) => f.diagnosis === name);
                          return (
                            <li key={name} role="treeitem" aria-selected={isSelected}>
                              <button className={`ptree__problem${isSelected ? ' ptree__problem--selected' : ''}`} onClick={() => setSelected(name)}>
                                <span className="option__radio" />
                                <span className="ptree__problem-text">
                                  <span className="ptree__problem-label">
                                    {name}
                                    {tried && <span className={`ptree__tried ptree__tried--${tried.verdict}`}>{tried.verdict === 'real-not-root' ? 'real, not the root' : 'tried'}</span>}
                                  </span>
                                  {catalogDescriptions[name] && <span className="ptree__problem-desc">{catalogDescriptions[name]}</span>}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>

            {earlier.length > 0 && (
              <p className="report__history">
                Earlier attempts: {earlier.map((f) => `${f.diagnosis} (${f.verdict === 'real-not-root' ? 'real, not the root' : f.verdict})`).join(' · ')}
              </p>
            )}

            <footer className="report__footer">
              <span className="report__selection">
                {selected ? (
                  <>
                    Selected: <strong>{selected}</strong>
                  </>
                ) : (
                  'No problem selected'
                )}
              </span>
              <button className={`apply-btn${selected && !submitting ? ' apply-btn--ready' : ''}`} aria-disabled={!selected || submitting} onClick={submit}>
                {submitting ? 'Checking…' : 'Submit report'}
              </button>
            </footer>
            {error && (
              <p className="report__error" role="alert">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
