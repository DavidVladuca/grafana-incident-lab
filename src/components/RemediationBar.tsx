import { Play } from 'lucide-react';
import type { GameOption } from '../game/session';

interface RemediationBarProps {
  options: GameOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onApply: (id: string) => void;
  /** An action is being applied, or why the last one could not be. */
  applying: boolean;
  error: string | null;
  /** The last applied action is one that does nothing yet. */
  unavailable: boolean;
}

export function RemediationBar({ options, selectedId, onSelect, onApply, applying, error, unavailable }: RemediationBarProps) {
  const ready = selectedId !== null && !applying;

  return (
    <section className="remediation remediation--repairing" aria-label="Repairing">
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">Repairing</span>
        <p className="status__text" role="status">
          {error ? (
            <span className="status__error">{error}</span>
          ) : unavailable ? (
            <strong className="status__early">This action isn’t available yet. Try another.</strong>
          ) : (
            'Choose and apply a remediation action for the reported problem.'
          )}
        </p>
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
                onClick={() => !applying && onSelect(option.id)}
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
        <button className={`apply-btn${ready ? ' apply-btn--ready' : ''}`} aria-disabled={!ready} onClick={() => ready && onApply(selectedId)}>
          <Play size={17} strokeWidth={1.6} />
          <span className="apply-btn__label">{applying ? 'Applying…' : 'Apply action'}</span>
        </button>
      </div>
    </section>
  );
}
