// Mock content for the UI. Replace with real simulation state later.

export interface Review {
  id: string;
  initials: string;
  color: string;
  rating: number; // 1–5
  minutesAgo: number;
  text: string;
}

export interface RemediationOption {
  id: string;
  title: string;
  description: string;
}

export interface Incident {
  id: string;
  number: string;
  title: string;
  summary: string;
  impact: string;
  reported: string;
  affects: string;
  reviews: Review[];
  options: RemediationOption[];
}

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

const defaultOptions: RemediationOption[] = [
  { id: 'scale', title: 'Scale the service', description: 'Increase the number of replicas.' },
  { id: 'rollback', title: 'Rollback deployment', description: 'Return to the previous version.' },
  { id: 'restart-db', title: 'Restart the database', description: 'Restart the database service.' },
  { id: 'memory', title: 'Investigate memory usage', description: 'Check for memory leaks or high usage.' },
];

export const incidents: Incident[] = [
  {
    id: 'incident-01',
    number: '01',
    title: 'Checkout failing',
    summary: 'Customers are unable to complete purchases and report frequent checkout errors.',
    impact: 'Orders are failing, which directly affects revenue and user trust.',
    reported: '2 min ago',
    affects: 'Checkout service',
    options: defaultOptions,
    reviews: [
      { id: 'r1', initials: 'JS', color: '#5e4f80', rating: 1, minutesAgo: 3, text: "Can't complete checkout — it keeps failing at the final step." },
      { id: 'r2', initials: 'MT', color: '#4c6285', rating: 1, minutesAgo: 5, text: 'Checkout is unavailable right now. Tried several times, same error.' },
      { id: 'r3', initials: 'ER', color: '#3f7262', rating: 2, minutesAgo: 7, text: "The products page won't load at all. Just a blank screen." },
      { id: 'r4', initials: 'DL', color: '#7a5b4b', rating: 1, minutesAgo: 9, text: 'The application crashes when I try to checkout.' },
      { id: 'r5', initials: 'KP', color: '#5a4c7c', rating: 1, minutesAgo: 11, text: 'Still can\'t place an order. Please fix this soon!' },
      { id: 'r6', initials: 'AN', color: '#8a3f5b', rating: 2, minutesAgo: 14, text: 'Payment spinner runs forever and then times out.' },
      { id: 'r7', initials: 'BW', color: '#3f7a7a', rating: 1, minutesAgo: 17, text: 'Got charged twice? Order page says it failed though.' },
      { id: 'r8', initials: 'SC', color: '#6a5a8a', rating: 3, minutesAgo: 21, text: 'Worked on the third attempt, but it was really slow.' },
      { id: 'r9', initials: 'RV', color: '#7a6a3f', rating: 1, minutesAgo: 26, text: 'Error 500 on checkout. Going to buy somewhere else.' },
    ],
  },
  {
    id: 'incident-02',
    number: '02',
    title: 'Pages loading slowly',
    summary: 'Customers report that product pages take a long time to load during peak hours.',
    impact: 'Slow pages increase bounce rate and abandoned carts.',
    reported: '4 min ago',
    affects: 'Catalog service',
    options: defaultOptions,
    reviews: [
      { id: 'r1', initials: 'LM', color: '#3f5f8a', rating: 2, minutesAgo: 2, text: 'Every product page takes ages to open.' },
      { id: 'r2', initials: 'TH', color: '#2f7a5a', rating: 1, minutesAgo: 6, text: 'Search results never finish loading.' },
      { id: 'r3', initials: 'OG', color: '#7a5a3f', rating: 3, minutesAgo: 10, text: 'Site is usable but very sluggish today.' },
    ],
  },
  {
    id: 'incident-03',
    number: '03',
    title: 'Database connection errors',
    summary: 'Intermittent errors appear across the site and some requests fail completely.',
    impact: 'Random failures across multiple services degrade the whole shop.',
    reported: '1 min ago',
    affects: 'Database',
    options: defaultOptions,
    reviews: [
      { id: 'r1', initials: 'FK', color: '#8a3f5b', rating: 1, minutesAgo: 1, text: 'Got a "something went wrong" page twice in a row.' },
      { id: 'r2', initials: 'PA', color: '#5b4a8a', rating: 2, minutesAgo: 4, text: 'My cart emptied itself after an error.' },
    ],
  },
];
