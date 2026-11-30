import { useEffect, useState } from 'react';
import { ArrowRight, Check, Clock } from 'lucide-react';
import { EARLY_CALL_PAUSE_SEC, type Outcome, type Recovery } from '../game/session';
import { NotYetPopover } from './NotYetPopover';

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

/** Seconds left of the pause that follows each "not yet" answer: the signals need time to change. */
function usePause(unsettled: string[]): number {
  const [left, setLeft] = useState(0);

  useEffect(() => {
    const until = unsettled.length ? Date.now() + EARLY_CALL_PAUSE_SEC * 1000 : 0;
    // Counted from the clock, so a tab left in the background catches up.
    const remaining = () => Math.max(0, Math.ceil((until - Date.now()) / 1000));
    setLeft(remaining());
    if (!until) return;
    const timer = window.setInterval(() => {
      setLeft(remaining());
      if (!remaining()) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [unsettled]);

  return left;
}

/**
 * The bottom bar after the right action: what to watch while the player decides whether the incident is over, then,
 * once the metrics agree, what showed it and what comes next.
 */
export function RecoveryBar({ action, recovery, outcome, unsettled, onResolve, onContinue, busy, error }: RecoveryBarProps) {
  const early = !outcome && unsettled.length > 0;
  const waitSec = usePause(unsettled);
  const paused = !outcome && waitSec > 0;
  const blocked = busy || paused;
  // The popup opens with each new answer; this remembers the one the player has closed.
  const [dismissed, setDismissed] = useState<string[] | null>(null);
  const open = early && dismissed !== unsettled;

  let label = 'Mark as resolved';
  if (outcome) label = outcome.next ? 'Continue' : 'Finish';
  else if (busy) label = 'Checking…';
  else if (paused) label = `Check again in ${waitSec} s`;

  return (
    <section className={`remediation remediation--${outcome ? 'resolved' : 'verifying'}`} aria-label={outcome ? 'Resolved' : 'Verifying'}>
      <div className="status">
        <span className="status__dot" />
        <span className="status__title">{outcome ? 'Resolved' : 'Verifying'}</span>
        <div className="status__text" role="status">
          {error ? (
            <span className="status__error">{error}</span>
          ) : outcome ? (
            'The metrics agree: the incident is over.'
          ) : (
            <div className="status__stack">
              <span className={early ? 'status__covered' : undefined}>{recovery.summary}</span>
              {early && (
                <button type="button" className="status__why" aria-expanded={open} onClick={() => setDismissed(null)}>
                  Not resolved yet · Why?
                </button>
              )}
            </div>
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
        <div className="resolve">
          <div className="notyet-anchor" role="status">
            {open && <NotYetPopover reasons={unsettled} onClose={() => setDismissed(unsettled)} />}
          </div>
          <button
            className={`apply-btn apply-btn--wide${blocked ? '' : ' apply-btn--ready'}`}
            aria-disabled={blocked}
            onClick={() => !blocked && (outcome ? onContinue() : onResolve())}
          >
            {outcome ? <ArrowRight size={17} strokeWidth={1.6} /> : paused ? <Clock size={17} strokeWidth={1.8} /> : <Check size={17} strokeWidth={1.8} />}
            <span className="apply-btn__label">{label}</span>
            {paused && <span className="apply-btn__wait" style={{ animationDuration: `${EARLY_CALL_PAUSE_SEC}s` }} aria-hidden="true" />}
          </button>
        </div>
        {outcome?.next && <p className="upnext">Next: {outcome.next}</p>}
      </div>
    </section>
  );
}
