import { useCallback, useEffect, useState } from 'react';
import { startIncident } from './sim/state';
import { incidents, investigationSteps } from './data/incidents';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { IncidentPanel } from './components/IncidentPanel';
import { InvestigationBar } from './components/InvestigationBar';
import { RemediationBar } from './components/RemediationBar';
import { ReportIssue } from './components/ReportIssue';
import { StartScreen } from './components/StartScreen';
import { type DiagnosisFeedback, submitDiagnosis } from './game/diagnose';

/** Each incident starts in investigation; submitting a report moves it to repairing. */
type Stage = 'investigation' | 'repairing';

export default function App() {
  const [started, setStarted] = useState(false);
  const [activeIndex] = useState(0);
  const [stage, setStage] = useState<Stage>('investigation');
  const [reportOpen, setReportOpen] = useState(false);
  // The report page: the picked diagnosis, the verdict on screen and every graded attempt, for the current incident.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<DiagnosisFeedback | null>(null);
  const [attempts, setAttempts] = useState<Pick<DiagnosisFeedback, 'diagnosisId' | 'verdict'>[]>([]);
  const [sending, setSending] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [selections, setSelections] = useState<Record<string, string>>({});

  const incident = incidents[activeIndex];

  // Break the fake shop in the way the active incident describes.
  useEffect(() => {
    if (started) startIncident(incident.id);
  }, [started, incident.id]);

  // A new incident starts with a closed, empty report.
  useEffect(() => {
    setReportOpen(false);
    setPickedId(null);
    setFeedback(null);
    setAttempts([]);
    setReportError(null);
  }, [incident.id]);

  // Only a correct report moves the incident on to repairing.
  const submitReport = async (diagnosisId: string) => {
    setSending(true);
    setReportError(null);
    try {
      const result = await submitDiagnosis(incident.id, diagnosisId);
      const { verdict } = result;
      setFeedback(result);
      setAttempts((list) => [...list.filter((a) => a.diagnosisId !== diagnosisId), { diagnosisId, verdict }]);
      if (verdict === 'correct') setStage('repairing');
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

  if (!started) {
    return (
      <div className="app app--screen">
        <Header total={incidents.length} activeIndex={null} />
        <StartScreen onStart={() => setStarted(true)} />
      </div>
    );
  }

  return (
    <div className="app">
      <Header total={incidents.length} activeIndex={activeIndex} />

      {/* The report page covers the workspace; the shop stays loaded underneath. */}
      <main className={`workspace${reportOpen ? ' workspace--report' : ''}`}>
        <BrowserPanel />
        <IncidentPanel incident={incident} />
        {reportOpen && (
          <ReportIssue
            selectedId={pickedId}
            onSelect={setPickedId}
            feedback={feedback}
            attempts={attempts}
            sending={sending}
            error={reportError}
            onSubmit={submitReport}
            onRetry={retryReport}
            onClose={closeReport}
          />
        )}
      </main>

      {stage === 'investigation' ? (
        <InvestigationBar
          steps={investigationSteps}
          activeStep={0}
          onReport={() => setReportOpen(true)}
        />
      ) : (
        <RemediationBar
          options={incident.options}
          selectedId={selections[incident.id] ?? null}
          onSelect={(id) => setSelections((s) => ({ ...s, [incident.id]: id }))}
        />
      )}
    </div>
  );
}
