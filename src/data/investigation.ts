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
