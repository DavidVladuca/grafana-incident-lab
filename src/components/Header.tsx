import { Fragment } from 'react';
import { BookOpen, CircleHelp } from 'lucide-react';
import type { Incident } from '../data/incidents';
import { LabLogo } from './LabLogo';

interface HeaderProps {
  incidents: Incident[];
  activeIndex: number;
  onSelect: (index: number) => void;
}

export function Header({ incidents, activeIndex, onSelect }: HeaderProps) {
  return (
    <header className="header">
      <span className="header__logo">
        <LabLogo />
      </span>
      <span className="header__title">Grafana Lab</span>
      <span className="header__sep" />
      <span className="header__project">WinterGear — Incident Learning Lab</span>

      <nav className="stepper" aria-label="Incidents">
        {incidents.map((incident, i) => (
          <Fragment key={incident.id}>
            {i > 0 && <span className="stepper__dash" />}
            <button
              className={`stepper__step${i === activeIndex ? ' stepper__step--active' : ''}`}
              onClick={() => onSelect(i)}
              aria-current={i === activeIndex ? 'step' : undefined}
            >
              <span className="stepper__num">{i + 1}</span>
              <span className="stepper__label">Incident {incident.number}</span>
            </button>
          </Fragment>
        ))}
      </nav>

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
