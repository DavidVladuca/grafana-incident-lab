import { Play, ServerOff } from 'lucide-react';
import { startScreen } from '../data/start';
import { useServices, type ServiceStatus } from '../game/services';

const STATUS_LABEL: Record<ServiceStatus, string> = {
  connecting: 'Connecting…',
  ready: 'Ready',
  down: 'Not running',
};

interface StartScreenProps {
  onStart: () => void;
  starting: boolean;
  error: string | null;
  /** Why the player is back here, when there is an earlier game. */
  note: string | null;
  /** Return to the game in progress, if the player came here from one. */
  onBack?: () => void;
}

export function StartScreen({ onStart, starting, error, note, onBack }: StartScreenProps) {
  const services = useServices();
  const list = [
    { name: 'Grafana', status: services.grafana },
    // Starting a game restarts the run: the generator reports itself unhealthy until the history is written.
    { name: 'Shop telemetry', status: starting && services.telemetry === 'down' ? 'connecting' : services.telemetry },
  ];
  const ready = list.every((s) => s.status === 'ready');
  const down = list.some((s) => s.status === 'down');

  return (
    <main className="start">
      <div className="start__inner">
        <img className="start__logo" src="/lab-logo.png" width={52} height={52} alt="" draggable={false} />
        <h1 className="start__title">Grafana Incident Lab</h1>
        <p className="start__lead">{startScreen.lead}</p>

        <ol className="start__steps">
          {startScreen.steps.map((s, i) => (
            <li key={s.title} className="start__step">
              <span className="start__num">{i + 1}</span>
              <span className="start__step-title">{s.title}</span>
              <span className="start__step-text">{s.text}</span>
            </li>
          ))}
        </ol>

        {note && <p className="start__note">{note}</p>}

        <ul className="start__services" aria-label="Lab services" aria-live="polite">
          {list.map((s) => (
            <li key={s.name} className={`start__service start__service--${s.status}`}>
              <span className="start__service-dot" />
              <span>{s.name}</span>
              <span className="start__service-status">{STATUS_LABEL[s.status]}</span>
            </li>
          ))}
        </ul>

        {down && (
          <div className="start__notice start__notice--down" role="alert">
            <ServerOff size={20} strokeWidth={1.7} />
            <div>
              <p className="start__notice-title">The lab services are not running</p>
              <p className="start__notice-text">
                Open Docker Desktop, then run this in a terminal in the project folder. This page connects by itself.
              </p>
              <code className="start__code">npm run lab:up</code>
            </div>
          </div>
        )}

        <button className="start__btn" onClick={onStart} disabled={!ready || starting}>
          <Play size={17} strokeWidth={1.8} />
          <span>{starting ? 'Preparing the shop…' : 'Start'}</span>
        </button>

        <p className="start__status" role="status">
          {error ? <span className="start__error">{error}</span> : starting ? 'This takes about ten seconds.' : ''}
        </p>

        {onBack && !starting && (
          <button className="start__back" onClick={onBack}>
            Back to your game
          </button>
        )}
      </div>
    </main>
  );
}
