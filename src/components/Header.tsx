import { BookOpen, CircleHelp, RotateCcw } from 'lucide-react';

interface HeaderProps {
  /** Number of the current incident, or 0 outside a game. */
  current: number;
  /** Number of incidents in the game. */
  total: number;
  /** Leave for the start page to begin again; absent outside a game. */
  onNewGame?: () => void;
}

export function Header({ current, total, onNewGame }: HeaderProps) {
  const percent = total ? Math.round((current / total) * 100) : 0;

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
          aria-valuemax={total}
          aria-valuenow={current}
          aria-valuetext={current ? `Incident ${current} of ${total}` : 'Not started'}
        >
          <span className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
      </div>

      <div className="header__actions">
        {onNewGame && (
          <button className="header__link" onClick={onNewGame}>
            <RotateCcw size={20} strokeWidth={1.6} />
            New game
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
