import { Play } from 'lucide-react';
import type { RemediationOption } from '../data/incidents';

interface RemediationBarProps {
  options: RemediationOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function RemediationBar({ options, selectedId, onSelect }: RemediationBarProps) {
  const ready = selectedId !== null;

  return (
    <section className="remediation remediation--repairing" aria-label="Repairing">
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">Repairing</span>
        <p className="status__text">Choose and apply a remediation action for the reported problem.</p>
      </div>

      <span className="remediation__sep remediation__sep--left" />

      <div className="remediation__choose">
        <h3 className="remediation__heading">Choose a remediation action</h3>
        <div className="options" role="radiogroup" aria-label="Remediation actions">
          {options.map((option) => {
            const selected = option.id === selectedId;
            return (
              <button
                key={option.id}
                role="radio"
                aria-checked={selected}
                className={`option${selected ? ' option--selected' : ''}`}
                onClick={() => onSelect(option.id)}
              >
                <span className="option__radio" />
                <span className="option__title">{option.title}</span>
                <span className="option__desc">{option.description}</span>
              </button>
            );
          })}
        </div>
      </div>

      <span className="remediation__sep remediation__sep--right" />

      <div className="remediation__apply">
        <button className={`apply-btn${ready ? ' apply-btn--ready' : ''}`} aria-disabled={!ready}>
          <Play size={17} strokeWidth={1.6} />
          <span className="apply-btn__label">Apply action</span>
        </button>
      </div>
    </section>
  );
}
