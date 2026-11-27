import { BookOpen, CircleHelp } from 'lucide-react';

interface HeaderProps {
  /** Number of incidents in the lab. */
  total: number;
  /** Zero-based index of the current incident. */
  activeIndex: number;
}

export function Header({ total, activeIndex }: HeaderProps) {
  const percent = Math.round(((activeIndex + 1) / total) * 100);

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
          aria-valuenow={activeIndex + 1}
          aria-valuetext={`Incident ${activeIndex + 1} of ${total}`}
        >
          <span className="progress__fill" style={{ width: `${percent}%` }} />
        </div>
      </div>

      <div className="header__actions">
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
