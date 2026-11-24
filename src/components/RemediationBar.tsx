import { useState } from 'react';
import { Play } from 'lucide-react';
import type { ChoiceView } from '../sim/api-types';

interface RemediationBarProps {
  options: ChoiceView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Sends the chosen action to the controller. */
  onApply: (id: string) => Promise<void>;
}

export function RemediationBar({ options, selectedId, onSelect, onApply }: RemediationBarProps) {
  const ready = selectedId !== null;
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    if (!selectedId || applying) return;
    setApplying(true);
    setError(null);
    try {
      await onApply(selectedId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setApplying(false);
    }
  };

  return (
    <section className="remediation remediation--repairing" aria-label="Repairing">
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">Repairing</span>
        <p className="status__text">Root cause found. Choose and apply one remediation action.</p>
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
                className={`option option--title-only${selected ? ' option--selected' : ''}`}
                onClick={() => onSelect(option.id)}
              >
                <span className="option__radio" />
                <span className="option__title">{option.title}</span>
              </button>
            );
          })}
        </div>
        {error && (
          <p className="remediation__error" role="alert">
            {error}
          </p>
        )}
      </div>

      <span className="remediation__sep remediation__sep--right" />

      <div className="remediation__apply">
        <button className={`apply-btn${ready && !applying ? ' apply-btn--ready' : ''}`} aria-disabled={!ready || applying} onClick={apply}>
          <Play size={17} strokeWidth={1.6} />
          <span className="apply-btn__label">{applying ? 'Applying…' : 'Apply action'}</span>
        </button>
      </div>
    </section>
  );
}
