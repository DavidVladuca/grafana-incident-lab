import { ArrowRight, Check } from 'lucide-react';
import type { Outcome, Recovery } from '../game/session';

interface RecoveryBarProps {
  /** Title of the applied action. */
  action: string;
  recovery: Recovery;
  /** Set once the incident is resolved. */
  outcome: Outcome | null;
  /** Why the last call came too early; empty otherwise. */
  unsettled: string[];
  onResolve: () => void;
  onContinue: () => void;
  /** A request is on its way, or why the last one failed. */
  busy: boolean;
  error: string | null;
}

/**
 * The bottom bar after the right action: what to watch while the player decides whether the incident is over, then,
 * once the metrics agree, what showed it and what comes next.
 */
export function RecoveryBar({ action, recovery, outcome, unsettled, onResolve, onContinue, busy, error }: RecoveryBarProps) {
  const early = !outcome && unsettled.length > 0;

  return (
    <section className="remediation remediation--repairing" aria-label={outcome ? 'Resolved' : 'Verifying'}>
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">{outcome ? 'Resolved' : 'Verifying'}</span>
        <div className="status__text" role="status">
          {error ? (
            <span className="status__error">{error}</span>
          ) : outcome ? (
            'The metrics agree: the incident is over.'
          ) : early ? (
            <>
              <strong className="status__early">Not resolved yet.</strong>
              <ul className="status__unsettled">
                {unsettled.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </>
          ) : (
            recovery.summary
          )}
        </div>
      </div>

      <span className="remediation__sep remediation__sep--left" />

      <div className="remediation__choose">
        <h3 className="remediation__heading">{outcome ? 'What shows it' : `Applied: ${action}`}</h3>
        <ul className="checks">
          {outcome
            ? outcome.proof.map((signal) => (
                <li key={signal} className="check check--proof">
                  <Check size={15} strokeWidth={2.2} />
                  <span className="check__text">{signal}</span>
                </li>
              ))
            : recovery.checks.map((check) => (
                <li key={check.label} className="check">
                  <span className="check__label">{check.label}</span>
                  <span className="check__text">{check.text}</span>
                </li>
              ))}
        </ul>
      </div>

      <span className="remediation__sep remediation__sep--right" />

      <div className="remediation__apply">
        <button
          className={`apply-btn apply-btn--wide${busy ? '' : ' apply-btn--ready'}`}
          aria-disabled={busy}
          onClick={() => !busy && (outcome ? onContinue() : onResolve())}
        >
          {outcome ? <ArrowRight size={17} strokeWidth={1.6} /> : <Check size={17} strokeWidth={1.8} />}
          <span className="apply-btn__label">
            {outcome ? (outcome.next ? 'Continue' : 'Finish') : busy ? 'Checking…' : 'Mark as resolved'}
          </span>
        </button>
        {outcome?.next && <p className="upnext">Next: {outcome.next}</p>}
      </div>
    </section>
  );
}
