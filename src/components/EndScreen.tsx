import { ArrowUpRight, RotateCcw, ShieldAlert } from 'lucide-react';
import { grafanaRunUrl } from '../game/services';
import type { Debrief, IncidentDebrief } from '../game/session';
import { LabLogo } from './LabLogo';
import { verdictNames } from './ReportResult';
import { healthVerdictNames } from '../data/verdicts';

interface EndScreenProps {
  debrief: Debrief;
  onPlayAgain: () => void;
  /** A new game is being prepared, or why it could not be. */
  starting: boolean;
  error: string | null;
}

const duration = (sec: number) => (sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`);
const number = (n: number) => n.toLocaleString('en-US');
function share(part: number, whole: number) {
  const percent = whole ? (100 * part) / whole : 0;
  return percent > 0 && percent < 0.1 ? 'under 0.1%' : `${percent.toFixed(1)}%`;
}

const requestsText = (requests: IncidentDebrief['requests']) =>
  requests ? `${number(requests.failed)} of ${number(requests.total)} (${share(requests.failed, requests.total)})` : 'Not available';

function IncidentCard({ index, incident }: { index: number; incident: IncidentDebrief }) {
  const facts: [string, string][] = [
    ['Cause', incident.cause],
    ['Action', incident.action],
    ['Cause found after', duration(incident.toDiagnosisSec)],
    ['Closed after', duration(incident.toCloseSec)],
    ['Early calls', number(incident.earlyCalls)],
    ['Failed requests', requestsText(incident.requests)],
    ['Result at closing', healthVerdictNames[incident.verdict ?? 'unknown']],
    ...incident.readings.map((r): [string, string] => [r.label, r.value]),
  ];

  return (
    <section className="result__card">
      <h2 className="result__card-title">
        Incident {String(index + 1).padStart(2, '0')} — {incident.title}
      </h2>
      <dl className="debrief__facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="debrief__sub">Your reports{incident.firstTry && ' · right first time'}</h3>
      <ol className="debrief__reports">
        {incident.reports.map((report, i) => (
          <li key={i} className={`chip chip--${report.verdict}`}>
            {report.label} · {verdictNames[report.verdict]}
          </li>
        ))}
      </ol>
      {incident.closeCauses.length > 0 && (
        <p className="debrief__note">Also true here, though not the cause: {incident.closeCauses.join(', ')}.</p>
      )}
    </section>
  );
}

/** The result of a finished game. */
export function EndScreen({ debrief, onPlayAgain, starting, error }: EndScreenProps) {
  const { incidents } = debrief;
  const sum = (value: (incident: IncidentDebrief) => number) => incidents.reduce((total, i) => total + value(i), 0);
  const counted = incidents.every((i) => i.requests);

  const totals: [string, string][] = [
    ['Time played', duration(Math.round((debrief.finishedAtMs - debrief.startedAtMs) / 1000))],
    ['Reports', number(sum((i) => i.reports.length))],
    ['Right first time', `${incidents.filter((i) => i.firstTry).length} of ${incidents.length}`],
    ['Early calls', number(sum((i) => i.earlyCalls))],
    ['Failed requests', counted ? number(sum((i) => i.requests!.failed)) : 'Not available'],
  ];

  return (
    <main className="debrief">
      <div className="debrief__inner">
        <h1 className="start__title">All three incidents closed</h1>

        <dl className="debrief__totals">
          {totals.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>

        <p className="debrief__note debrief__counting">
          Failed requests are those the shop answered with an error. Connections dropped when a pod crashes are not counted.
        </p>

        <div className="debrief__incidents">
          {incidents.map((incident, i) => (
            <IncidentCard key={incident.title} index={i} incident={incident} />
          ))}
        </div>

        <section className="debrief__risks">
          <ShieldAlert size={22} strokeWidth={1.6} />
          <div>
            <h2 className="result__card-title">What is still at risk</h2>
            <ul>
              {debrief.risks.map((risk) => (
                <li key={risk}>{risk}</li>
              ))}
            </ul>
            <p className="debrief__note">
              Rating of your side of the system: <strong>{debrief.rating}</strong>.{' '}
              {debrief.providerStillSlow && 'It does not cover the payment provider: it is still slow and sometimes fails, and nothing on your side fixes that. '}
              The rating and the risks come from the design’s reference assessment; they were not simulated.
            </p>
          </div>
        </section>

        <div className="debrief__actions">
          <a
            className="grafana-btn debrief__grafana"
            href={grafanaRunUrl(debrief.runId, debrief.startedAtMs, debrief.finishedAtMs)}
            target="_blank"
            rel="noopener noreferrer"
          >
            <LabLogo size={18} className="grafana-btn__logo" />
            <span className="grafana-btn__label">Review in Grafana</span>
            <ArrowUpRight size={20} strokeWidth={2} />
          </a>
          <button className="start__btn" onClick={onPlayAgain} disabled={starting}>
            <RotateCcw size={17} strokeWidth={1.8} />
            <span>{starting ? 'Preparing the shop…' : 'Play again'}</span>
          </button>
        </div>
        <p className="start__status" role="status">
          {error ? <span className="start__error">{error}</span> : starting ? 'This takes about ten seconds.' : ''}
        </p>
      </div>
    </main>
  );
}
