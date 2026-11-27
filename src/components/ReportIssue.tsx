import { useEffect, useRef, useState } from 'react';
import { CircleCheck, Search, X } from 'lucide-react';
import { diagnosisCategories } from '../data/diagnoses';

interface ReportIssueProps {
  selectedId: string | null;
  onSelect: (diagnosisId: string) => void;
  /** Set once a report has been submitted; the page then shows a confirmation. */
  submittedId: string | null;
  onSubmit: (diagnosisId: string) => void;
  onClose: () => void;
}

const allEntries = diagnosisCategories.flatMap((c) => c.entries);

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

/** Covers the workspace. The list is the same in every incident and never hints at the answer. */
export function ReportIssue({ selectedId, onSelect, submittedId, onSubmit, onClose }: ReportIssueProps) {
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const selected = allEntries.find((e) => e.id === selectedId);
  const submitted = allEntries.find((e) => e.id === submittedId);
  const categories = matching(query);

  // Focus the search on opening, and the Close button once the report is in (the search is gone by then).
  useEffect(() => {
    (searchRef.current ?? closeRef.current)?.focus();
  }, [submittedId]);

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
          <p className="report__lead">Select the problem you think is causing the incident.</p>
        </div>

        {!submitted && (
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

        <button ref={closeRef} className="report__close" onClick={onClose}>
          <X size={16} strokeWidth={1.75} />
          Close
        </button>
      </header>

      {submitted ? (
        <div className="report__body">
          <div className="report__done" role="status">
            <CircleCheck className="report__done-icon" size={20} strokeWidth={1.75} />
            <div>
              <p className="report__done-title">Report submitted</p>
              <p className="report__done-text">
                You reported <strong>{submitted.label}</strong>. Close this page and choose a remediation action in the
                Repairing panel below.
              </p>
            </div>
          </div>
        </div>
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
                      return (
                        <button
                          key={entry.id}
                          role="radio"
                          aria-checked={checked}
                          className={`problem${checked ? ' problem--selected' : ''}`}
                          onClick={() => onSelect(entry.id)}
                        >
                          <span className="problem__radio" />
                          <span className="problem__label">{entry.label}</span>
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
              {selected ? (
                <>
                  Selected: <strong>{selected.label}</strong>
                </>
              ) : (
                'No problem selected'
              )}
            </span>
            <button
              className={`apply-btn${selected ? ' apply-btn--ready' : ''}`}
              aria-disabled={!selected}
              onClick={() => selected && onSubmit(selected.id)}
            >
              Submit report
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
