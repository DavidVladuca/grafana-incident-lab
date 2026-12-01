import { useCallback, useEffect, useState } from 'react';
import { setShopHealth } from './sim/state';
import { investigationSteps } from './data/investigation';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { EndScreen } from './components/EndScreen';
import { IncidentPanel } from './components/IncidentPanel';
import { InvestigationBar } from './components/InvestigationBar';
import { RecoveryBar } from './components/RecoveryBar';
import { RemediationBar } from './components/RemediationBar';
import { ReportIssue } from './components/ReportIssue';
import { StartScreen } from './components/StartScreen';
import { TimeSkip } from './components/TimeSkip';
import { type DiagnosisFeedback, submitDiagnosis } from './game/diagnose';
import { useGame } from './game/useGame';

export default function App() {
  const { game, starting, startError, start, changing, changeError, apply, close, skip, proceed, refresh } = useGame();
  /** The new run the player is waiting for, from the click until the answer. */
  const [jump, setJump] = useState<'skip' | 'next' | null>(null);
  /** The player asked for a new game while one is going on. */
  const [leaving, setLeaving] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  // The report page: the picked diagnosis and the verdict on screen. What has been reported is kept by the game.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<DiagnosisFeedback | null>(null);
  const [sending, setSending] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  // Answers to the last action and the last call, until the player moves on.
  const [unavailable, setUnavailable] = useState(false);
  const [unsettled, setUnsettled] = useState<string[]>([]);

  /** The game on screen. One that is over, or whose simulation is gone, sends the player to the start page. */
  const playing = game && game.phase !== 'finished' && game.simulation !== 'lost' ? game : null;
  const incidentKey = playing ? `${playing.runId} ${playing.incidentId}` : null;
  const incidentId = playing?.incidentId;

  // The fake shop fails and lags as the game's telemetry says. While a new run is written there is no reading, and the
  // last one stays; without a game, the shop works.
  const shop = playing?.shop ?? null;
  const isPlaying = playing !== null;
  useEffect(() => {
    if (!isPlaying) setShopHealth(null);
    else if (shop) setShopHealth(shop);
  }, [isPlaying, shop]);

  // A new incident starts with a closed, empty report and no action picked.
  useEffect(() => {
    setReportOpen(false);
    setPickedId(null);
    setFeedback(null);
    setReportError(null);
    setSelectedOptionId(null);
    setUnavailable(false);
    setUnsettled([]);
  }, [incidentKey]);

  const selectOption = (id: string) => {
    setSelectedOptionId(id);
    setUnavailable(false);
  };
  const applyOption = async (id: string) => {
    setUnavailable(false);
    const answer = await apply(id);
    if (answer && !answer.applied) setUnavailable(true);
  };
  const closeCall = async () => {
    setUnsettled([]);
    const answer = await close();
    if (answer) setUnsettled(answer.unsettled);
  };

  const skipTime = async () => {
    setUnsettled([]);
    setJump('skip');
    await skip();
    setJump(null);
  };
  const goOn = async () => {
    // Only a further incident needs a new run; finishing the game does not.
    if (game?.outcome?.next) setJump('next');
    await proceed();
    setJump(null);
  };

  const submitReport = async (diagnosisId: string) => {
    if (!incidentId) return;
    setSending(true);
    setReportError(null);
    try {
      const result = await submitDiagnosis(incidentId, diagnosisId);
      // Only a correct report moves the incident on to repairing; ask at once rather than wait for the next poll.
      await refresh();
      setFeedback(result);
    } catch {
      setReportError('The report could not be checked.');
    } finally {
      setSending(false);
    }
  };
  const retryReport = () => {
    setFeedback(null);
    setPickedId(null);
  };
  const closeReport = useCallback(() => setReportOpen(false), []);

  const startNew = async () => {
    if (await start()) setLeaving(false);
  };

  // Nothing to show until the game server has said whether a game is in progress.
  if (game === undefined) {
    return (
      <div className="app app--screen">
        <Header current={0} total={0} />
        <main className="start" aria-busy="true" />
      </div>
    );
  }

  // A finished game shows its result until a new one begins, whatever has happened to its simulation since.
  if (game?.debrief) {
    return (
      <div className="app app--screen">
        <Header current={game.incidentCount} total={game.incidentCount} />
        <EndScreen debrief={game.debrief} onPlayAgain={startNew} starting={starting} error={startError} />
      </div>
    );
  }

  if (!playing || leaving || starting) {
    const note = game?.simulation === 'lost' && !starting ? 'The simulation was restarted, so your last game cannot go on.' : null;
    return (
      <div className="app app--screen">
        <Header current={0} total={playing?.incidentCount ?? 0} />
        <StartScreen
          onStart={startNew}
          starting={starting}
          error={startError}
          note={note}
          onBack={playing && leaving ? () => setLeaving(false) : undefined}
        />
      </div>
    );
  }

  return (
    <div className="app">
      <Header current={playing.incidentNumber} total={playing.incidentCount} onNewGame={() => setLeaving(true)} />
      {/* The server says so too, so a reload during the wait keeps it on screen. */}
      {(jump ?? playing.writing) && <TimeSkip kind={(jump ?? playing.writing)!} progress={playing.writingProgress} />}

      {/* The report page covers the workspace; the shop stays loaded underneath. */}
      <main className={`workspace${reportOpen ? ' workspace--report' : ''}`}>
        <BrowserPanel />
        <IncidentPanel number={playing.incidentNumber} incident={playing.incident} />
        {playing.simulation === 'unreachable' && (
          <p className="workspace__alert" role="alert">
            The simulation is not responding. Check that Docker is running, then run <code>npm run lab:up</code>.
          </p>
        )}
        {reportOpen && (
          <ReportIssue
            selectedId={pickedId}
            onSelect={setPickedId}
            feedback={feedback}
            attempts={playing.reports}
            sending={sending}
            error={reportError}
            onSubmit={submitReport}
            onRetry={retryReport}
            onClose={closeReport}
          />
        )}
      </main>

      {playing.recovery ? (
        <RecoveryBar
          action={playing.options?.find((o) => o.id === playing.appliedOptionId)?.title ?? ''}
          recovery={playing.recovery}
          outcome={playing.outcome}
          unsettled={unsettled}
          onClose={closeCall}
          onSkip={skipTime}
          onContinue={goOn}
          busy={changing}
          error={changeError}
        />
      ) : playing.options ? (
        <RemediationBar
          options={playing.options}
          selectedId={selectedOptionId}
          onSelect={selectOption}
          onApply={applyOption}
          applying={changing}
          error={changeError}
          unavailable={unavailable}
        />
      ) : (
        <InvestigationBar steps={investigationSteps} onReport={() => setReportOpen(true)} />
      )}
    </div>
  );
}
