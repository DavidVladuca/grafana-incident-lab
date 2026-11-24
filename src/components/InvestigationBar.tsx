import { TriangleAlert } from 'lucide-react';
import type { InvestigationStep } from '../data/incidents';

interface InvestigationBarProps {
  steps: InvestigationStep[];
  /** Zero-based index of the highlighted step. */
  activeStep: number;
  /** Diagnoses submitted in this incident so far. */
  attempts: number;
  onReport: () => void;
}

export function InvestigationBar({ steps, activeStep, attempts, onReport }: InvestigationBarProps) {
  return (
    <section className="remediation" aria-label="Investigation">
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">Investigation</span>
        <p className="status__text">Analyze the system in Grafana and identify the issue.</p>
      </div>

      <span className="remediation__sep remediation__sep--left" />

      <div className="remediation__choose">
        <h3 className="remediation__heading">Investigation steps</h3>
        <ol className="isteps">
          {steps.map((step, i) => (
            <li
              key={step.id}
              className={`istep${i === activeStep ? ' istep--active' : ''}`}
              aria-current={i === activeStep ? 'step' : undefined}
            >
              <span className="istep__marker">
                <span className="istep__num">{i + 1}</span>
              </span>
              <span className="istep__title">{step.title}</span>
              <span className="istep__desc">{step.description}</span>
            </li>
          ))}
        </ol>
      </div>

      <span className="remediation__sep remediation__sep--right" />

      <div className="remediation__apply remediation__apply--center remediation__apply--stack">
        <button className="report-btn" onClick={onReport}>
          <TriangleAlert size={17} strokeWidth={1.8} />
          <span>Report issue</span>
        </button>
        {attempts > 0 && <span className="report-btn__note">{attempts === 1 ? '1 attempt so far' : `${attempts} attempts so far`}</span>}
      </div>
    </section>
  );
}
