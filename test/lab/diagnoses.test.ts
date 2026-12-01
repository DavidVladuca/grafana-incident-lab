// The Report issue list must offer every diagnosis of the design, and the lab must not ship the design's answers.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';
import { stories } from '../../server/game/content.ts';
import { diagnosisCategories } from '../../src/data/diagnoses.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const design = JSON.parse(readFileSync(new URL('../../grafana_incident_tree_FINAL_ARCHITECTURE.json', import.meta.url), 'utf8')) as {
  designMeta: { diagnosisDefinitions: Record<string, { category: string; label: string }> };
  nodes: Record<string, { diagnosis?: { primaryIds?: string[]; presentSecondaryIds?: string[]; wrongExampleIds?: string[] }; assessment?: { recurrenceIssues: { explanation: string }[] } }>;
};
const listed = diagnosisCategories.flatMap((c) => c.entries.map((e) => ({ ...e, category: c.name })));

describe('Report issue list', () => {
  it('offers exactly the diagnoses of the design, with their categories and labels', () => {
    const want = Object.entries(design.designMeta.diagnosisDefinitions).map(([id, d]) => `${id} | ${d.category} | ${d.label}`);
    expect(listed.map((e) => `${e.id} | ${e.category} | ${e.label}`).sort()).toEqual(want.sort());
  });

  it('covers every diagnosis any node refers to', () => {
    const ids = new Set(listed.map((e) => e.id));
    for (const [node, { diagnosis }] of Object.entries(design.nodes)) {
      for (const id of [...(diagnosis?.primaryIds ?? []), ...(diagnosis?.presentSecondaryIds ?? []), ...(diagnosis?.wrongExampleIds ?? [])]) expect(ids.has(id), `${node}: ${id}`).toBe(true);
    }
  });

  it('describes every entry', () => {
    for (const e of listed) expect(e.description.length, e.id).toBeGreaterThan(20);
  });
});

describe('the lab does not ship the answers', () => {
  it('no source file imports the design JSON', () => {
    const sources = (readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[]).filter((f) => /\.(ts|tsx)$/.test(f));
    expect(sources.length).toBeGreaterThan(10);
    for (const f of sources) {
      const text = readFileSync(new URL(`../../src/${f.replaceAll('\\', '/')}`, import.meta.url), 'utf8');
      expect(text, f).not.toMatch(/(from|import\()\s*['"][^'"]*grafana_incident_tree/);
    }
  });

  it('the built bundle holds no answer keys', async () => {
    const result = await build({ root, logLevel: 'silent', build: { write: false } });
    const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
    const code = outputs.map((o) => (o.type === 'chunk' ? o.code : '')).join('\n');
    expect(code).toContain('application.memory_leak'); // the list itself is in the bundle
    for (const key of ['primaryIds', 'presentSecondaryIds', 'wrongExampleIds', 'diagnosisDefinitions']) expect(code).not.toContain(key);
    expect(code).not.toContain('Correct: you found the root cause'); // feedback texts stay with the game server
    // ...and so does the story.
    for (const story of Object.values(stories)) for (const text of [story.summary, ...Object.values(story.repairs)]) expect(code).not.toContain(text);
    expect(code).not.toContain('Every pod applies the new configuration'); // nor what to watch after a repair
    for (const { explanation } of design.nodes['n-AAA'].assessment!.recurrenceIssues) expect(code).not.toContain(explanation); // risks arrive with the result
  });
});
