import { useEffect, useState } from 'react';
import { startIncident } from './sim/state';
import { incidents, investigationSteps, problemTree } from './data/incidents';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { IncidentPanel } from './components/IncidentPanel';
import { InvestigationBar } from './components/InvestigationBar';
import { RemediationBar } from './components/RemediationBar';

/** Each incident starts in investigation; submitting a report moves it to repairing. */
type Stage = 'investigation' | 'repairing';

export default function App() {
  const [activeIndex] = useState(0);
  const [stage, setStage] = useState<Stage>('investigation');
  const [reportedProblemId, setReportedProblemId] = useState<string | null>(null);
  // Incremented each time "Report issue" is pressed so the browser opens/focuses the report tab.
  const [reportRequest, setReportRequest] = useState(0);
  const [selections, setSelections] = useState<Record<string, string>>({});

  const incident = incidents[activeIndex];

  // Break the fake shop in the way the active incident describes.
  useEffect(() => startIncident(incident.id), [incident.id]);

  const submitReport = (problemId: string) => {
    setReportedProblemId(problemId);
    setStage('repairing');
  };

  return (
    <div className="app">
      <Header total={incidents.length} activeIndex={activeIndex} />

      <main className="workspace">
        <BrowserPanel
          incident={incident}
          problems={problemTree}
          reportRequest={reportRequest}
          reportedProblemId={reportedProblemId}
          onSubmitReport={submitReport}
        />
        <IncidentPanel incident={incident} />
      </main>

      {stage === 'investigation' ? (
        <InvestigationBar
          steps={investigationSteps}
          activeStep={0}
          onReport={() => setReportRequest((n) => n + 1)}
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
