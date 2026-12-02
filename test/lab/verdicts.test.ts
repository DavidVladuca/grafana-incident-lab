// The end screen colours results: every rating the design can give, and every verdict, must have a colour of its own,
// or a new one would silently show up grey (src/data/verdicts.ts).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { healthVerdictNames, ratingTone, toneOfRating, verdictTone } from '../../src/data/verdicts.ts';

const design = JSON.parse(readFileSync(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8')) as {
  nodes: Record<string, { assessment?: { localTier: string } }>;
};

describe('end screen colours', () => {
  it('gives every rating of the design a colour, and nothing else', () => {
    const ratings = new Set(Object.values(design.nodes).flatMap((n) => (n.assessment ? [n.assessment.localTier] : [])));
    expect([...ratings].sort()).toEqual(Object.keys(ratingTone).sort());
  });

  it('orders the ratings from good to bad', () => {
    expect(['Resilient', 'Stable with debt', 'Degraded', 'Outage'].map(toneOfRating)).toEqual(['good', 'fine', 'warn', 'bad']);
    expect(toneOfRating('Something new')).toBe('neutral');
  });

  it('gives every verdict a colour: green, amber and red', () => {
    expect(Object.keys(verdictTone).sort()).toEqual(Object.keys(healthVerdictNames).sort());
    expect(verdictTone).toEqual({ stable: 'good', 'partly-stable': 'warn', 'still-failing': 'bad' });
  });
});
