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

/** Each incident starts in investigation; submitting a report moves it to repairing. */
type Stage = 'investigation' | 'repairing';

export default function App() {
  const [started, setStarted] = useState(false);
  const [activeIndex] = useState(0);
  const [stage, setStage] = useState<Stage>('investigation');
  const [reportOpen, setReportOpen] = useState(false);
  // The diagnosis picked on the report page, and the one submitted. Both belong to the current incident.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [reportedId, setReportedId] = useState<string | null>(null);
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
    setReportedId(null);
  }, [incident.id]);

  const submitReport = (diagnosisId: string) => {
    setReportedId(diagnosisId);
    setStage('repairing');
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
            submittedId={reportedId}
            onSubmit={submitReport}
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
