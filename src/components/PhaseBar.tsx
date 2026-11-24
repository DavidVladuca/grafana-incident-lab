import { useEffect, useRef, useState } from 'react';
import type { Phase } from '../sim/api-types';

interface PhaseBarProps {
  phase: Extract<Phase, 'settling' | 'holding' | 'verification' | 'recurrence'>;
  incident: number;
  /** Title of the action applied in this incident, if this browser saw it being applied. */
  appliedTitle: string | null;
  /** ISO time at which a timed phase ends. */
  endsAt: string | null;
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Shown instead of the remediation bar while a change is rolling out and while the system is observed. */
export function PhaseBar({ phase, incident, appliedTitle, endsAt }: PhaseBarProps) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);

  // The first remaining time seen for this phase is the full length, so the bar can show how far along it is.
  const endMs = endsAt ? Date.parse(endsAt) : null;
  const total = useRef<{ key: string; ms: number } | null>(null);
  const key = `${phase}:${endsAt}`;
  if (endMs !== null && (!total.current || total.current.key !== key)) total.current = { key, ms: Math.max(1, endMs - Date.now()) };
  const remaining = endMs === null ? null : Math.max(0, endMs - now);
  const fraction = remaining === null || !total.current ? null : 1 - remaining / total.current.ms;

  const content: Record<string, { title: string; status: string; heading: string; text: string }> = {
    settling: {
      title: 'Rolling out',
      status: 'Applying your change',
      heading: appliedTitle ? `Applying: ${appliedTitle}` : 'Applying your change',
      text: 'The change is rolling out. Watch the deployment and pod panels in Grafana to see it land. Recovery, if any, follows once it has finished.',
    },
    holding: {
      title: 'Watching the recovery',
      status: 'Observing the system',
      heading: appliedTitle ? `Applied: ${appliedTitle}` : 'Change applied',
      text:
        incident < 3
          ? 'The change is in. See whether customers and the dashboards recover before the next incident arrives.'
          : 'The change is in. When this wait is over, your system is tested under sustained peak traffic.',
    },
    verification: {
      title: 'Verification run',
      status: 'Testing your fixes',
      heading: 'Peak traffic is replayed against your system',
      text: 'Watch the dashboards to see how the system holds. Your fixes are judged on what happens now.',
    },
    recurrence: {
      title: 'Recurrence run',
      status: 'Stress test',
      heading: 'The worst conditions return and stay',
      text: 'One last stretch of the hardest conditions. When it ends, the final report is ready.',
    },
  };
  const c = content[phase]!;
  const timed = remaining !== null;

  return (
    <section className="remediation remediation--phase" aria-label={c.title} aria-live="polite">
      <div className="status">
        <span className="status__dot status__dot--pulse" />
        <span className="status__title">{c.title}</span>
        <p className="status__text">{c.status}</p>
      </div>

      <span className="remediation__sep remediation__sep--left" />

      <div className="remediation__choose">
        <h3 className="remediation__heading">{c.heading}</h3>
        <p className="phase__text">{c.text}</p>
        <div
          className={`phase__track${timed ? '' : ' phase__track--indeterminate'}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)}
          aria-label="Time left in this phase"
        >
          <span className="phase__fill" style={fraction === null ? undefined : { width: `${Math.round(fraction * 100)}%` }} />
        </div>
      </div>

      <span className="remediation__sep remediation__sep--right" />

      <div className="remediation__apply remediation__apply--center phase__time">
        <span className="phase__clock">{timed ? clock(remaining!) : '…'}</span>
        <span className="phase__clock-label">{timed ? 'left in this phase' : 'waiting for the rollout'}</span>
      </div>
    </section>
  );
}
