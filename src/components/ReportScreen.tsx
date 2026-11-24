import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { IncidentReport, Report, ReportIssueRow } from '../sim/api-types';

const TIER_TEXT: Record<Report['health'], string> = {
  Resilient: 'The system holds up under the worst conditions we threw at it, with nothing left that matters.',
  'Stable with debt': 'The system holds, but some weaknesses remain that will cost you later.',
  Degraded: 'The system survives but suffers badly under stress. Real problems are still open.',
  Outage: 'Under pressure the system goes down. The fixes did not remove what was breaking it.',
};

const TIER_CLASS: Record<Report['health'], string> = {
  Resilient: 'resilient',
  'Stable with debt': 'debt',
  Degraded: 'degraded',
  Outage: 'outage',
};

function Issues({ title, subtitle, issues }: { title: string; subtitle: string; issues: ReportIssueRow[] }) {
  return (
    <section className="final__card">
      <h3 className="final__card-title">{title}</h3>
      <p className="final__card-sub">{subtitle}</p>
      {issues.length === 0 ? (
        <p className="final__none">No issues left.</p>
      ) : (
        <ul className="final__issues">
          {issues.map((i) => (
            <li key={i.id} className="final__issue">
              <span className={`sev sev--${i.severity}`}>{i.severity}</span>
              <span>{i.label}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Incident({ incident }: { incident: IncidentReport }) {
  const d = incident.diagnosis;
  return (
    <section className="final__card">
      <h3 className="final__card-title">{incident.name}</h3>
      <dl className="final__facts">
        <dt>Root cause</dt>
        <dd>{d.rootCause.join(' and ')}</dd>
        <dt>Your diagnosis</dt>
        <dd>
          {d.solvedWith ?? 'Not diagnosed'} — {d.attempts === 1 ? '1 attempt' : `${d.attempts} attempts`}
          {d.firstTry ? ', right the first time' : ''}
        </dd>
        <dt>Also real</dt>
        <dd>
          {d.trueSecondaries.length === 0 ? 'Nothing else was involved.' : d.trueSecondaries.map((s) => (d.secondariesFound.includes(s) ? `${s} (you found it)` : s)).join(' · ')}
        </dd>
        <dt>Your action</dt>
        <dd>{incident.action?.title ?? 'None taken'}</dd>
      </dl>
    </section>
  );
}

interface ReportScreenProps {
  report: Report;
  onPlayAgain: () => Promise<void>;
}

export function ReportScreen({ report, onPlayAgain }: ReportScreenProps) {
  const [starting, setStarting] = useState(false);
  const minutes = Math.max(1, Math.round(report.durationSec / 60));

  return (
    <div className="final">
      <div className="final__inner">
        <header className="final__header">
          <div>
            <h1 className="final__title">Final report</h1>
            <p className="final__sub">
              {minutes} min on call · {report.totals.attempts} diagnoses submitted · {report.totals.firstTrySuccesses} of {report.incidents.length} right the first time
            </p>
          </div>
          <button
            className="apply-btn apply-btn--ready final__again"
            onClick={async () => {
              setStarting(true);
              try {
                await onPlayAgain();
              } finally {
                setStarting(false);
              }
            }}
          >
            <RotateCcw size={16} strokeWidth={1.8} />
            <span>{starting ? 'Starting…' : 'Play again'}</span>
          </button>
        </header>

        <section className={`final__tier final__tier--${TIER_CLASS[report.health]}`}>
          <span className="final__tier-label">System health</span>
          <span className="final__tier-name">{report.health}</span>
          <span className="final__tier-text">{TIER_TEXT[report.health]}</span>
        </section>

        <div className="final__grid">
          <Issues title="Verification run" subtitle="Sustained peak traffic, replayed against your final system." issues={report.verification} />
          <Issues title="Recurrence run" subtitle="The worst conditions return and stay." issues={report.recurrence} />
        </div>

        <h2 className="final__heading">The incidents, with the answers</h2>
        <div className="final__grid final__grid--three">
          {report.incidents.map((i) => (
            <Incident key={i.number} incident={i} />
          ))}
        </div>
      </div>
    </div>
  );
}
