import { useEffect, useState } from 'react';
import { investigationSteps } from './data/incidents';
import { briefFor } from './data/briefs';
import { grafanaHomeUrl } from './game/client';
import { useGame } from './game/useGame';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { IncidentPanel } from './components/IncidentPanel';
import { InvestigationBar } from './components/InvestigationBar';
import { RemediationBar } from './components/RemediationBar';
import { PhaseBar } from './components/PhaseBar';
import { StartScreen } from './components/StartScreen';
import { ReportScreen } from './components/ReportScreen';
import { PreparingScreen } from './components/PreparingScreen';

export default function App() {
  const g = useGame();
  const { game } = g;

  // Incremented each time "Report issue" is pressed so the browser opens/focuses the report tab.
  const [reportRequest, setReportRequest] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [grafanaOpened, setGrafanaOpened] = useState(false);

  // Each incident starts fresh: no selected action, Grafana not opened yet.
  const incidentNumber = game?.incident.number ?? 0;
  const gameId = game?.gameId ?? null;
  useEffect(() => {
    setSelected(null);
    setGrafanaOpened(false);
  }, [gameId, incidentNumber]);

  const endGame = () => void g.stop().catch(() => undefined);

  // No game yet (or the controller is down): the start screen.
  if (!game) {
    return (
      <div className="app app--screen">
        <Header game={null} />
        <StartScreen down={g.down} connecting={g.view === null && !g.down} onStart={g.start} />
      </div>
    );
  }

  const header = <Header game={{ incident: game.incident.number, phase: game.phase }} onEnd={endGame} />;

  if (game.phase === 'finished') {
    return (
      <div className="app app--screen">
        {header}
        {g.report ? (
          <ReportScreen report={g.report} onPlayAgain={g.start} />
        ) : (
          <div className="final">
            <div className="final__inner">
              <p className="final__sub">Preparing your report…</p>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (game.phase === 'error') {
    return (
      <div className="app app--screen">
        {header}
        <div className="start">
          <div className="start__inner">
            <h1 className="start__title">Something went wrong</h1>
            <p className="start__lead">The game stopped: {game.error ?? 'unknown error'}. Check that the lab services are still running (npm run lab:up), then start again.</p>
            <button className="start__btn" onClick={() => void g.start().catch(() => undefined)}>
              <span>Start a new game</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // The backend is still getting the system ready (the first incident does not exist yet): nothing to investigate.
  if (game.phase === 'preparing') {
    return (
      <div className="app app--screen">
        {header}
        <PreparingScreen endsAt={game.phaseEndsAt} />
      </div>
    );
  }

  const brief = briefFor(game.incident.number);
  const inIncident = game.phase === 'diagnosing' || game.phase === 'choosing';
  const activeStep = reportRequest > 0 ? 3 : game.diagnosis.attempts > 0 ? 3 : grafanaOpened ? 1 : 0;

  return (
    <div className="app">
      {header}

      <main className="workspace">
        <BrowserPanel
          reportRequest={reportRequest}
          report={{
            incidentNumber: game.incident.number,
            incidentTitle: brief.title,
            catalog: game.catalog,
            diagnosis: game.diagnosis,
            onSubmit: g.diagnose,
          }}
        />
        <IncidentPanel
          brief={brief}
          reviews={g.reviews}
          since={g.incidentSince}
          onOpenGrafana={() => {
            window.open(grafanaHomeUrl(game.runId), '_blank', 'noopener');
            setGrafanaOpened(true);
          }}
        />
      </main>

      {game.phase === 'diagnosing' && (
        <InvestigationBar steps={investigationSteps} activeStep={activeStep} attempts={game.diagnosis.attempts} onReport={() => setReportRequest((n) => n + 1)} />
      )}
      {game.phase === 'choosing' && game.choices && (
        <RemediationBar options={game.choices} selectedId={selected} onSelect={setSelected} onApply={g.act} />
      )}
      {!inIncident && (game.phase === 'settling' || game.phase === 'holding' || game.phase === 'verification' || game.phase === 'recurrence') && (
        <PhaseBar phase={game.phase} incident={game.incident.number} appliedTitle={g.applied[game.incident.number] ?? null} endsAt={game.phaseEndsAt} />
      )}
    </div>
  );
}
