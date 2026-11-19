import { useState } from 'react';
import { incidents } from './data/incidents';
import { Header } from './components/Header';
import { BrowserPanel } from './components/BrowserPanel';
import { IncidentPanel } from './components/IncidentPanel';
import { RemediationBar } from './components/RemediationBar';

export default function App() {
  const [activeIndex] = useState(0);
  const [selections, setSelections] = useState<Record<string, string>>({});

  const incident = incidents[activeIndex];

  return (
    <div className="app">
      <Header total={incidents.length} activeIndex={activeIndex} />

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
