import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { diagnosisCategories } from '../data/diagnoses';
import type { DiagnosisFeedback } from '../game/diagnose';
import { type Attempt, ReportResult, verdictNames } from './ReportResult';

interface ReportIssueProps {
  selectedId: string | null;
  onSelect: (diagnosisId: string) => void;
  /** The verdict being shown; null while the list is shown. */
  feedback: DiagnosisFeedback | null;
  /** Everything reported in this incident, oldest first. */
  attempts: Omit<Attempt, 'label'>[];
  /** A report is being checked, or the last one could not be. */
  sending: boolean;
  error: string | null;
  onSubmit: (diagnosisId: string) => void;
  /** Leave a close or wrong verdict and pick again. */
  onRetry: () => void;
  onClose: () => void;
}

const allEntries = diagnosisCategories.flatMap((c) => c.entries);
const labelOf = (id: string) => allEntries.find((e) => e.id === id)?.label ?? id;

/** Categories with only the entries that contain every word of the query (in the name, description or category). */
function matching(query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return diagnosisCategories
    .map((category) => ({
      ...category,
      entries: category.entries.filter((e) => {
        const text = `${category.name} ${e.label} ${e.description}`.toLowerCase();
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((category) => category.entries.length > 0);
}

/**
 * Covers the workspace. The list is the same in every incident and never hints at the answer; it only marks the
 * problems the player has already reported.
 */
export function ReportIssue({ selectedId, onSelect, feedback, attempts, sending, error, onSubmit, onRetry, onClose }: ReportIssueProps) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const actionRef = useRef<HTMLButtonElement>(null);

  const selected = allEntries.find((e) => e.id === selectedId);
  const categories = matching(query);

  // Focus the search on the list, and the verdict's button once a report is in (the search is gone by then).
  useEffect(() => {
    (searchRef.current ?? actionRef.current)?.focus();
  }, [feedback]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <section className="report" aria-labelledby="report-title">
      <header className="report__header">
        <div className="report__heading">
          <h2 className="report__title" id="report-title">
            Report issue
          </h2>
          <p className="report__lead">
            {feedback ? 'Here is how your report holds up.' : 'Select the problem you think is causing the incident.'}
          </p>
        </div>

        {!feedback && (
          <label className="report__search">
            <Search size={15} strokeWidth={1.75} />
            <input
              ref={searchRef}
              type="search"
              placeholder="Search problems"
              aria-label="Search problems"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Esc first clears the search; a second press closes the page.
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery('');
                }
              }}
            />
          </label>
        )}

        <button className="report__close" onClick={onClose}>
          <X size={16} strokeWidth={1.75} />
          Close
        </button>
      </header>

      {feedback ? (
        <ReportResult
          feedback={feedback}
          label={labelOf(feedback.diagnosisId)}
          attempts={attempts.map((a) => ({ ...a, label: labelOf(a.diagnosisId) }))}
          actionRef={actionRef}
          onContinue={feedback.verdict === 'correct' ? onClose : onRetry}
        />
      ) : (
        <>
          <div className="report__body">
            {categories.length === 0 ? (
              <p className="report__empty">No problem matches “{query}”.</p>
            ) : (
              <div className="report__columns" role="radiogroup" aria-label="Problems">
                {categories.map((category) => (
                  <div key={category.name} className="rcat" role="group" aria-label={category.name}>
                    <h3 className="rcat__title">{category.name}</h3>
                    {category.entries.map((entry) => {
                      const checked = entry.id === selectedId;
                      const tried = attempts.find((a) => a.diagnosisId === entry.id)?.verdict;
                      return (
                        <button
                          key={entry.id}
                          role="radio"
                          aria-checked={checked}
                          className={`problem${checked ? ' problem--selected' : ''}${tried ? ` problem--${tried}` : ''}`}
                          onClick={() => onSelect(entry.id)}
                        >
                          <span className="problem__radio" />
                          <span className="problem__label">
                            {entry.label}
                            {tried && <span className={`chip chip--${tried}`}>{verdictNames[tried]}</span>}
                          </span>
                          <span className="problem__desc">{entry.description}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          <footer className="report__footer">
            <span className="report__selection" aria-live="polite">
              {error ? (
                <span className="report__error">{error} Try submitting again.</span>
              ) : selected ? (
                <>
                  Selected: <strong>{selected.label}</strong>
                </>
              ) : (
                'No problem selected'
              )}
            </span>
            <button
              className={`apply-btn${selected && !sending ? ' apply-btn--ready' : ''}`}
              aria-disabled={!selected || sending}
              onClick={() => selected && !sending && onSubmit(selected.id)}
            >
              {sending ? 'Checking…' : 'Submit report'}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
