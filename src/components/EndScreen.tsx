import { ArrowUpRight, CircleCheck, CircleX, Info, RotateCcw, ShieldAlert, TriangleAlert } from 'lucide-react';
import { grafanaUrlAt } from '../game/services';
import type { Debrief, IncidentDebrief } from '../game/session';
import { verdictNames } from './ReportResult';
import { closedText, healthVerdictNames, toneOfRating, verdictTone, type Tone } from '../data/verdicts';

/** The icon of a tone, so that colour is never the only signal. */
function ToneIcon({ tone, size }: { tone: Tone; size: number }) {
  const props = { size, strokeWidth: 2, 'aria-hidden': true };
  if (tone === 'bad') return <CircleX {...props} />;
  if (tone === 'warn') return <TriangleAlert {...props} />;
  if (tone === 'neutral') return <Info {...props} />;
  return <CircleCheck {...props} />;
}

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

/** What the player did, a line each: the label on the left, the answer on the right. */
const linesOf = (incident: IncidentDebrief): [string, string][] => [
  ['Cause found after', duration(incident.toDiagnosisSec)],
  ['Closed', incident.skipped ? 'Skipped ahead 15 minutes' : `Watched live, after ${duration(incident.toCloseSec)}`],
  ['Early calls', number(incident.earlyCalls)],
  ['Failed requests', requestsText(incident.requests)],
];

/**
 * The cards share their rows (CSS subgrid), so what one card writes on two lines does not push the rest of it out of line
 * with the others. A card has the same rows whatever it says: head, cause, action, four lines, the readings, the reports,
 * their note (only when some card has one) and the Grafana link, which is last and so also how many rows a card spans.
 */
const ROW = { head: 1, cause: 2, action: 3, lines: 4, readings: 8, reports: 9, chips: 10, note: 11 };
const linkRow = (note: boolean) => (note ? 12 : 11);

function IncidentCard({ index, incident, note }: { index: number; incident: IncidentDebrief; note: boolean }) {
  const tone = verdictTone[incident.verdict];

  return (
    <section className={`result__card tone--${tone}`} style={{ gridRow: `span ${linkRow(note)}` }}>
      <div className="debrief__card-head" style={{ gridRow: ROW.head }}>
        <h2 className="result__card-title">
          Incident {String(index + 1).padStart(2, '0')}: {incident.title}
        </h2>
        <span className="verdict-pill" title="The shop over the 15 minutes after your action">
          <ToneIcon tone={tone} size={14} />
          <span className="sr-only">Result, 15 minutes after: </span>
          {healthVerdictNames[incident.verdict]}
        </span>
      </div>
      <dl className="debrief__facts">
        <div style={{ gridRow: ROW.cause }}>
          <dt>Cause</dt>
          <dd>{incident.cause}</dd>
        </div>
        <div style={{ gridRow: ROW.action }}>
          <dt>Action</dt>
          <dd>{incident.action}</dd>
        </div>
        {linesOf(incident).map(([name, value], i) => (
          <div key={name} className="debrief__line" style={{ gridRow: ROW.lines + i }}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <section className="debrief__readings" style={{ gridRow: ROW.readings }}>
        <h3 className="debrief__sub">{closedText.readings}</h3>
        <dl className="debrief__tiles">
          {incident.readings.map((r) => (
            <div key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <h3 className="debrief__sub" style={{ gridRow: ROW.reports }}>
        Your reports{incident.firstTry && ' · right first time'}
      </h3>
      <ol className="debrief__reports" style={{ gridRow: ROW.chips }}>
        {incident.reports.map((report, i) => (
          <li key={i} className={`chip chip--${report.verdict}`}>
            {report.label} · {verdictNames[report.verdict]}
          </li>
        ))}
      </ol>
      {incident.closeCauses.length > 0 && (
        <p className="debrief__note" style={{ gridRow: ROW.note }}>
          Also true here, though not the cause: {incident.closeCauses.join(', ')}.
        </p>
      )}
      <a className="debrief__link" style={{ gridRow: linkRow(note) }} href={grafanaUrlAt(incident.review)} target="_blank" rel="noopener noreferrer">
        Review in Grafana
        <ArrowUpRight size={14} strokeWidth={2} />
      </a>
    </section>
  );
}

/** The result of a finished game. */
export function EndScreen({ debrief, onPlayAgain, starting, error }: EndScreenProps) {
  const { incidents } = debrief;
  const sum = (value: (incident: IncidentDebrief) => number) => incidents.reduce((total, i) => total + value(i), 0);
  const counted = incidents.every((i) => i.requests);
  const ratingTone = toneOfRating(debrief.rating);
  const note = incidents.some((i) => i.closeCauses.length > 0);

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

        <section className={`rating tone--${ratingTone}`} aria-label="Rating of your side of the system">
          <ToneIcon tone={ratingTone} size={44} />
          <div>
            <div className="rating__caption">Rating of your side of the system</div>
            <div className="rating__value">{debrief.rating}</div>
            <p className="rating__why">
              {incidents.every((i) => i.verdict === 'stable')
                ? 'Every incident closed stable. The rating goes with the risks listed below.'
                : 'The rating goes with how the incidents ended and the risks listed below.'}
            </p>
            <p className="debrief__note">
              {debrief.providerStillSlow && 'It does not cover the payment provider: it is still slow and sometimes fails, and nothing on your side fixes that. '}
              The rating and the risks come from the design’s reference assessment; they were not simulated.
            </p>
          </div>
        </section>

        <div className="debrief__summary">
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
        </div>

        <div className="debrief__incidents">
          {incidents.map((incident, i) => (
            <IncidentCard key={incident.title} index={i} incident={incident} note={note} />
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
          </div>
        </section>

        <div className="debrief__actions">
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
