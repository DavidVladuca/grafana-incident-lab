// Text the player sees must never name a fault, a cause or the right action, or say that the data is simulated.
// Checked here for what the lab itself writes: briefs, catalog descriptions, review templates and fixed UI strings.
// The built bundle is scanned separately (bundle.test.ts).

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { briefs } from '../../src/data/briefs';
import { catalogDescriptions } from '../../src/data/catalog';
import { investigationSteps } from '../../src/data/incidents';
import { TEMPLATES } from '../../src/game/reviews';

const tree = JSON.parse(readFileSync(new URL('../../grafana_incident_tree_v2.json', import.meta.url), 'utf8')) as {
  designMeta: { diagnosisCatalog: Record<string, string[]> };
  nodes: Record<string, { symptoms: string; scenario: string; evidence: string; rootCause: string; secondary: string; notes: string; outcome: string; choices: { immediate: string; later: string; notes: string }[] }>;
};

/** The step 2 giveaway list (telemetry), plus words that say the data is made up. "incident" is the lab's own word, so it is allowed. */
/** "root cause" is the concept the player is asked to name, so fixed UI strings may use it; texts about a particular system may not. */
const ROOT_CAUSE = /root.?cause/i;
const GIVEAWAY = /new-leaky|new-safe|legacy|defect|inject|synthetic|simulat|generator|telemetry-sim|\bfault|hidden|scenario|\bfake\b|\bmock\b|\bpretend|\bartificial|\bdummy\b/i;

/** Words that name a cause or an action. Allowed in catalog descriptions (they define terms), never in briefs or reviews. */
const CAUSE_WORDS = /memory|leak|index|n\+1|pool|connection|cache|replica|roll ?back|deploy|release|retry|retries|breaker|transaction|restart|scale|provider|idempoten|stampede|rate.?limit|backoff|failover|pgbouncer|timeout|hotfix|patch/i;

const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9+ ]+/g, ' ').split(/\s+/).filter(Boolean);
function shingles(text: string, n: number): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

const designTexts = Object.values(tree.nodes).flatMap((n) => [n.symptoms, n.scenario, n.evidence, n.rootCause, n.secondary, n.notes, n.outcome, ...n.choices.flatMap((c) => [c.immediate, c.later, c.notes])]);
const designShingles = new Set(designTexts.flatMap((t) => [...shingles(t, 4)]));

const briefTexts = briefs.flatMap((b) => [b.title, b.summary, b.impact, b.affects]);
const reviewTexts = Object.values(TEMPLATES).flatMap((t) => t.texts);
const catalogTexts = Object.values(catalogDescriptions);
const uiTexts = investigationSteps.flatMap((s) => [s.title, s.description]);

describe('briefs, catalog descriptions and reviews are spoiler-free', () => {
  it('there is one brief per incident, numbered 1 to 3', () => {
    expect(briefs.map((b) => b.number)).toEqual([1, 2, 3]);
  });

  it('every catalog entry of the design has a description, and nothing else does', () => {
    const entries = Object.values(tree.designMeta.diagnosisCatalog).flat();
    expect(entries.length).toBe(30);
    expect(Object.keys(catalogDescriptions).sort()).toEqual([...entries].sort());
  });

  it('no giveaway word anywhere', () => {
    for (const t of [...briefTexts, ...reviewTexts, ...catalogTexts, ...uiTexts]) expect(t, t).not.toMatch(GIVEAWAY);
    for (const t of [...briefTexts, ...reviewTexts, ...catalogTexts]) expect(t, t).not.toMatch(ROOT_CAUSE);
  });

  it('briefs and reviews name no cause and no remedy', () => {
    for (const t of [...briefTexts, ...reviewTexts]) expect(t, t).not.toMatch(CAUSE_WORDS);
  });

  it('nothing is copied from the design: no four-word run appears in any node or choice text', () => {
    for (const t of [...briefTexts, ...reviewTexts, ...catalogTexts, ...uiTexts]) {
      for (const s of shingles(t, 4)) expect(designShingles.has(s), `"${s}" in "${t}" also appears in the design texts`).toBe(false);
    }
  });

  it('descriptions are the same for every incident: short, neutral and non-empty', () => {
    for (const [name, text] of Object.entries(catalogDescriptions)) {
      expect(text.length, name).toBeGreaterThan(15);
      expect(text.length, name).toBeLessThan(120);
    }
  });

  it('descriptions do not contain the name of another entry that would point at it', () => {
    // A description may explain its own term, but must not name a different entry of the catalog.
    const entries = Object.keys(catalogDescriptions);
    for (const [name, text] of Object.entries(catalogDescriptions)) {
      for (const other of entries) {
        if (other === name) continue;
        const short = other.split(' / ')[0]!.toLowerCase();
        expect(text.toLowerCase().includes(short), `"${name}" description mentions "${other}"`).toBe(false);
      }
    }
  });
});
