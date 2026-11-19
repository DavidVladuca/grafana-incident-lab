import { useState } from 'react';
import { ChevronRight, CircleCheck, Folder, FolderOpen } from 'lucide-react';
import { findProblem, type Incident, type ProblemNode } from '../data/incidents';

interface ReportIssueProps {
  incident: Incident;
  problems: ProblemNode[];
  /** Set once a report has been submitted; the page then shows a confirmation. */
  submittedId: string | null;
  onSubmit: (problemId: string) => void;
}

export function ReportIssue({ incident, problems, submittedId, onSubmit }: ReportIssueProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(problems.map((p) => p.id)));
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selected = selectedId ? findProblem(selectedId, problems) : undefined;
  const submitted = submittedId ? findProblem(submittedId, problems) : undefined;

  return (
    <div className="report">
      <div className="report__inner">
        <header className="report__header">
          <h2 className="report__title">Report issue</h2>
          <p className="report__subtitle">
            Incident {incident.number} — {incident.title}
          </p>
        </header>

        {submitted ? (
          <div className="report__done" role="status">
            <CircleCheck className="report__done-icon" size={20} strokeWidth={1.75} />
            <div>
              <p className="report__done-title">Report submitted</p>
              <p className="report__done-text">
                You reported <strong>{submitted.label}</strong>. Choose a remediation action in the Repairing
                panel below.
              </p>
            </div>
          </div>
        ) : (
          <>
            <p className="report__lead">Select the problem you think is causing this incident.</p>

            <ul className="ptree" role="tree" aria-label="Problems">
              {problems.map((category) => {
                const open = expanded.has(category.id);
                return (
                  <li key={category.id} role="treeitem" aria-expanded={open} className="ptree__group">
                    <button className="ptree__category" onClick={() => toggle(category.id)}>
                      <ChevronRight className={`ptree__chevron${open ? ' ptree__chevron--open' : ''}`} size={14} />
                      {open ? <FolderOpen size={15} strokeWidth={1.6} /> : <Folder size={15} strokeWidth={1.6} />}
                      <span className="ptree__category-label">{category.label}</span>
                      <span className="ptree__count">{category.children?.length ?? 0}</span>
                    </button>

                    {open && (
                      <ul role="group" className="ptree__children">
                        {category.children?.map((problem) => {
                          const isSelected = problem.id === selectedId;
                          return (
                            <li key={problem.id} role="treeitem" aria-selected={isSelected}>
                              <button
                                className={`ptree__problem${isSelected ? ' ptree__problem--selected' : ''}`}
                                onClick={() => setSelectedId(problem.id)}
                              >
                                <span className="option__radio" />
                                <span className="ptree__problem-text">
                                  <span className="ptree__problem-label">{problem.label}</span>
                                  {problem.description && (
                                    <span className="ptree__problem-desc">{problem.description}</span>
                                  )}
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

            <footer className="report__footer">
              <span className="report__selection">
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
      </div>
    </div>
  );
}
