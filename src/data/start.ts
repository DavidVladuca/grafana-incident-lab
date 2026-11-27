// Text of the start page. Player-visible: it must not name a fault, a cause or an action.
export const startScreen = {
  lead: 'You are the engineer on call for WinterGear, an online shop for winter sports gear. Three incidents are about to hit the shop. Find what is wrong, fix it, and leave the system in good shape.',
  steps: [
    { title: 'Read the symptoms', text: 'Customers are struggling. Check the shop yourself and read what they write.' },
    { title: 'Investigate in Grafana', text: 'Use dashboards, metrics, logs and traces to find out why.' },
    { title: 'Report, then repair', text: 'Name the root cause, then pick an action and watch what happens.' },
  ],
};
