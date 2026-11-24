import { useState } from 'react';
import { Play, ServerOff } from 'lucide-react';
import { CONTROLLER_URL } from '../game/client';

interface StartScreenProps {
  /** True while the game controller cannot be reached. */
  down: boolean;
  /** True until the first answer from the controller. */
  connecting: boolean;
  onStart: () => Promise<void>;
}

const STEPS = [
  { title: 'Read the symptoms', text: 'Customers are struggling. Check the shop yourself and read what they write.' },
  { title: 'Investigate in Grafana', text: 'Use ordinary on-call dashboards, Explore, logs and traces to find out why.' },
  { title: 'Report, then repair', text: 'Name the root cause, then pick one of four actions and watch what happens.' },
];

export function StartScreen({ down, connecting, onStart }: StartScreenProps) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      await onStart();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="start">
      <div className="start__inner">
        <img className="start__logo" src="/lab-logo.png" width={52} height={52} alt="" draggable={false} />
        <h1 className="start__title">Grafana Incident Lab</h1>
        <p className="start__lead">
          You are the engineer on call for <strong>WinterGear</strong>, an online shop for winter sports gear. Three incidents hit the shop during one long
          night. Find what is wrong, fix it, and leave the system in good shape.
        </p>

        <ol className="start__steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="start__step">
              <span className="start__num">{i + 1}</span>
              <span className="start__step-title">{s.title}</span>
              <span className="start__step-text">{s.text}</span>
            </li>
          ))}
        </ol>

        {down ? (
          <div className="start__notice start__notice--down" role="alert">
            <ServerOff size={20} strokeWidth={1.7} />
            <div>
              <p className="start__notice-title">The game controller is not running</p>
              <p className="start__notice-text">
                Start the lab services in a terminal, then this page connects by itself (it looks for the controller at {CONTROLLER_URL}):
              </p>
              <code className="start__code">npm run lab:up</code>
            </div>
          </div>
        ) : (
          <button className="start__btn" onClick={start} disabled={starting || connecting}>
            <Play size={17} strokeWidth={1.8} />
            <span>{starting ? 'Starting…' : connecting ? 'Connecting…' : 'Start game'}</span>
          </button>
        )}
        {error && (
          <p className="start__error" role="alert">
            {error}
          </p>
        )}
        <p className="start__hint">A full game takes about 25 minutes at normal speed. You can end it at any time from the header.</p>
      </div>
    </div>
  );
}
