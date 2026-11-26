import { useEffect, useRef, useState } from 'react';

interface PreparingScreenProps {
  /** ISO time the system is expected to be ready; null when that is not known. */
  endsAt: string | null;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Shown while the system is being made ready for the first incident (the incident brief appears when it is). */
export function PreparingScreen({ endsAt }: PreparingScreenProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  // The first remaining time seen is the full wait, so the bar can show how far along it is.
  const endMs = endsAt ? Date.parse(endsAt) : null;
  const total = useRef<number | null>(null);
  if (endMs !== null && total.current === null) total.current = Math.max(1, endMs - Date.now());
  const remaining = endMs === null ? null : Math.max(0, endMs - now);
  const fraction = remaining === null || total.current === null ? null : 1 - remaining / total.current;

  return (
    <div className="start">
      <div className="start__inner" aria-live="polite">
        <h1 className="start__title">Getting WinterGear ready</h1>
        <p className="start__lead">
          The shop is opening for the night and customers are arriving. Your shift starts as soon as everything is up, and the first incident brief appears
          then. Nothing needs doing until it does.
        </p>
        <div
          className={`phase__track${fraction === null ? ' phase__track--indeterminate' : ''}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
          aria-label="Time until the shift starts"
        >
          <span className="phase__fill" style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }} />
        </div>
        <p className="start__lead">{remaining === null ? 'This takes a few minutes.' : remaining > 0 ? `About ${clock(remaining)} to go.` : 'Almost there…'}</p>
      </div>
    </div>
  );
}
