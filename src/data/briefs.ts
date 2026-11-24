// One player-safe brief per incident, in customer and business language. What the player learns about a particular
// path comes from the live customer view (reviews, the shop itself) and from Grafana, never from text written here:
// a brief says what customers and the business are experiencing, and nothing about a cause or a remedy.

export interface Brief {
  /** Incident number, 1..3. */
  number: number;
  title: string;
  summary: string;
  impact: string;
  affects: string;
}

export const briefs: Brief[] = [
  {
    number: 1,
    title: 'Customers can’t check out',
    summary: 'Shoppers report errors and long waits when they place an order. Support tickets about failed purchases are piling up.',
    impact: 'Orders are being lost, which hits revenue and customer trust.',
    affects: 'Checkout',
  },
  {
    number: 2,
    title: 'Sale day: store under pressure',
    summary: 'The big sale is on and many more shoppers are arriving than on a normal day. Customers report slow pages and orders that don’t go through.',
    impact: 'The busiest hours of the year, with sales and the brand’s reputation on the line.',
    affects: 'Product pages and checkout',
  },
  {
    number: 3,
    title: 'Checkout stalls at payment',
    summary: 'Many customers get stuck on the payment step: it spins, then fails. A few say they were charged but never got a confirmation.',
    impact: 'Lost orders, possible duplicate charges and a surge of angry support tickets.',
    affects: 'Checkout and payments',
  },
];

export function briefFor(incidentNumber: number): Brief {
  return briefs.find((b) => b.number === incidentNumber) ?? briefs[0]!;
}
