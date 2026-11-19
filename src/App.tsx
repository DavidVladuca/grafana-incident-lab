import { useEffect, useState } from 'react';
import { startIncident } from './sim/state';
import { incidents } from './data/incidents';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { IncidentPanel } from './components/IncidentPanel';
import { RemediationBar } from './components/RemediationBar';

export default function App() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [selections, setSelections] = useState<Record<string, string>>({});

  const incident = incidents[activeIndex];

  // Break the fake shop in the way the active incident describes.
  useEffect(() => startIncident(incident.id), [incident.id]);

  return (
    <div className="app">
      <Header incidents={incidents} activeIndex={activeIndex} onSelect={setActiveIndex} />

      <main className="workspace">
        <BrowserPanel />
        <IncidentPanel incident={incident} />
      </main>

      <RemediationBar
        options={incident.options}
        selectedId={selections[incident.id] ?? null}
        onSelect={(id) => setSelections((s) => ({ ...s, [incident.id]: id }))}
      />
    </div>
  );
}
