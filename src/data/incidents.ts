// Static lab content that is the same for every game. Incident briefs are in briefs.ts, the diagnosis catalog descriptions
// in catalog.ts; everything that changes during a game comes from the game controller.

export interface InvestigationStep {
  id: string;
  title: string;
  description: string;
}

export const investigationSteps: InvestigationStep[] = [
  { id: 'grafana', title: 'Open Grafana', description: 'Check dashboards and metrics.' },
  { id: 'reports', title: 'Review user reports', description: 'Reproduce the issue from reports.' },
  { id: 'find', title: 'Find the problem', description: 'Identify the likely root cause.' },
  { id: 'report', title: 'Report it', description: 'Summarize and confirm your findings.' },
];
