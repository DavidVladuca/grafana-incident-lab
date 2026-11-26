import { BookOpen, CircleHelp, LogOut } from 'lucide-react';
import type { Phase } from '../sim/api-types';

const TOTAL_INCIDENTS = 3;

/** How far through the whole game the player is, 0..1: three incidents, then verification and recurrence. */
export function gameProgress(incident: number, phase: Phase): number {
  const slice = 0.22;
  if (phase === 'finished') return 1;
  if (phase === 'recurrence') return 0.92;
  if (phase === 'verification') return 0.78;
  const within: Record<string, number> = { diagnosing: 0.15, choosing: 0.5, settling: 0.7, holding: 0.9, error: 0, preparing: 0 };
  return Math.min(0.66, (incident - 1) * slice + (within[phase] ?? 0) * slice);
}

const PHASE_LABEL: Record<Phase, string> = {
  preparing: 'Getting ready',
  diagnosing: 'Investigating',
  choosing: 'Choosing an action',
  settling: 'Applying the change',
  holding: 'Watching the recovery',
  verification: 'Verification run',
  recurrence: 'Recurrence run',
  finished: 'Final report',
  error: 'Problem',
};

interface HeaderProps {
  /** The running game, or null on the start screen. */
  game: { incident: number; phase: Phase } | null;
  onEnd?: () => void;
}

export function Header({ game, onEnd }: HeaderProps) {
  const fraction = game ? gameProgress(game.incident, game.phase) : 0;
  const percent = Math.round(fraction * 100);
  const inIncidents = game && !['verification', 'recurrence', 'finished'].includes(game.phase);
  const valueText = game
    ? inIncidents
      ? `Incident ${game.incident} of ${TOTAL_INCIDENTS} · ${PHASE_LABEL[game.phase]}`
      : PHASE_LABEL[game.phase]
    : 'Not started';

  return (
    <header className="header">
      <span className="header__logo">
        <img src="/lab-logo.png" width={26} height={26} alt="" draggable={false} />
      </span>
      <span className="header__title">Grafana Incident Lab</span>

      <div className="progress">
        <span className="progress__label" id="lab-progress-label">
          Progress
        </span>
        <div
          className="progress__track"
          role="progressbar"
          aria-labelledby="lab-progress-label"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={valueText}
        >
          <span className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
        <span className="progress__state">{valueText}</span>
      </div>

      <div className="header__actions">
        {game && onEnd && (
          <button className="header__link" onClick={onEnd}>
            <LogOut size={20} strokeWidth={1.6} />
            End game
          </button>
        )}
        <button className="header__link">
          <BookOpen size={20} strokeWidth={1.6} />
          Guide
        </button>
        <button className="header__link">
          <CircleHelp size={21} strokeWidth={1.6} />
          Help
        </button>
      </div>
    </header>
  );
}
