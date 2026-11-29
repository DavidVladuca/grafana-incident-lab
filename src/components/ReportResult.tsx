import type { Ref } from 'react';
import { CircleCheck, CircleX, TriangleAlert } from 'lucide-react';
import type { DiagnosisFeedback, Verdict } from '../game/diagnose';

const icons: Record<Verdict, typeof CircleCheck> = { correct: CircleCheck, close: TriangleAlert, wrong: CircleX };

export const verdictNames: Record<Verdict, string> = { correct: 'Correct', close: 'Close', wrong: 'Not it' };

export interface Attempt {
  diagnosisId: string;
  label: string;
  verdict: Verdict;
}

interface ReportResultProps {
  feedback: DiagnosisFeedback;
  /** Name of the reported problem. */
  label: string;
  /** Everything reported in this incident, oldest first. */
  attempts: Attempt[];
  actionRef: Ref<HTMLButtonElement>;
  /** Go back to the list (close or wrong) or on to the repair (correct). */
  onContinue: () => void;
}

/** The verdict on one report, filling the report page. */
export function ReportResult({ feedback, label, attempts, actionRef, onContinue }: ReportResultProps) {
  const Icon = icons[feedback.verdict];
  const correct = feedback.verdict === 'correct';

  return (
    <>
      <div className={`report__body result result--${feedback.verdict}`}>
        <div className="result__inner">
          <div className="result__banner" role="status">
            <Icon className="result__icon" size={44} strokeWidth={1.5} />
            <div>
              <p className="result__reported">
                You reported <strong>{label}</strong>
              </p>
              <h3 className="result__headline">{feedback.headline}</h3>
              <p className="result__summary">{feedback.summary}</p>
            </div>
          </div>

          <div className="result__sections">
            {feedback.sections.map((section) => (
              <section key={section.title} className="result__card">
                <h4 className="result__card-title">{section.title}</h4>
                <ul className="result__items">
                  {section.items.map((item) => (
                    <li key={item.label ?? item.text}>
                      {item.label && <span className="result__item-label">{item.label}</span>}
                      <span>{item.text}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <div className="result__attempts">
            <span>Your reports</span>
            <ol>
              {attempts.map((a) => (
                <li key={a.diagnosisId} className={`chip chip--${a.verdict}`}>
                  {a.label} · {verdictNames[a.verdict]}
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>

      <footer className="report__footer">
        <span className="report__selection">
          {correct ? 'Next: choose a remediation action in the Repairing panel.' : 'Investigate further, then report again.'}
        </span>
        <button ref={actionRef} className="apply-btn apply-btn--ready" onClick={onContinue}>
          {correct ? 'Choose a remediation' : 'Try another problem'}
        </button>
      </footer>
    </>
  );
}
