// The browser must only ever receive player-safe data. Two guards:
//  1. the lab's source never imports the design tree or the answer-key code (types only), and
//  2. the spoiler scan of the built bundle works (it finds planted leaks) and the real dist/ passes it.
// The scan also runs after every `npm run build`.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs helper without types
import { designTexts, scanBundle } from '../../server/scripts/scan-bundle.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const tree = JSON.parse(readFileSync(join(root, 'grafana_incident_tree_v2.json'), 'utf8'));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('the lab source does not import the answer', () => {
  const sources = files(join(root, 'src')).filter((f) => /\.(ts|tsx)$/.test(f) && !/[\\/]src[\\/]sim[\\/]/.test(f));
  const FORBIDDEN_MODULES = /grafana_incident_tree|sim\/(?:diagnosis|scoring|actions|tree)(?:\.ts)?['"]/;

  it('has lab sources to check', () => {
    expect(sources.length).toBeGreaterThan(20);
  });

  it('no lab file imports the tree, diagnosis, scoring or actions, except as types', () => {
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!/^\s*(?:import|export)\b/.test(line) && !/\bfrom\s+['"]/.test(line) && !/\bimport\(/.test(line)) continue;
        if (!FORBIDDEN_MODULES.test(line)) continue;
        expect(/^\s*import type\b|^\s*export type\b/.test(line), `${file}: ${line.trim()}`).toBe(true);
      }
    }
  });

  it('the only src/sim module the lab imports at runtime is the types file (SHOP_ROUTES included)', () => {
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/^\s*import\s+(?!type\b)[^;]*from\s+['"]([^'"]*sim\/[^'"]+)['"]/gm)) {
        expect(m[1], file).toMatch(/sim\/api-types$/);
      }
    }
  });
});

describe('bundle spoiler scan', () => {
  function plant(content: string, name = 'assets/lab-test.js'): string {
    const dir = mkdtempSync(join(tmpdir(), 'bundle-scan-'));
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, name), content);
    return dir;
  }

  it('collects design texts from nodes, choices and events', () => {
    expect(designTexts(tree).length).toBeGreaterThan(500);
  });

  it('is quiet about an innocent bundle', () => {
    expect(scanBundle(plant('console.log("Start game"); const a = {title:"Checkout stalls at payment"};'), tree)).toEqual([]);
  });

  it('finds a copied root cause, even re-quoted, escaped or split by punctuation', () => {
    const text: string = tree.nodes['n-root'].rootCause;
    for (const variant of [text, JSON.stringify(text), text.replace(/ /g, '\\u0020 '), text.replace(/'/g, "\\'").toUpperCase()]) {
      expect(scanBundle(plant(`var x=${JSON.stringify(variant)};`), tree).join('\n'), variant).toContain('design text');
    }
  });

  it('finds choice outcomes, symptoms and event texts', () => {
    const samples: string[] = [
      tree.nodes['n-root'].choices[0].immediate,
      tree.nodes['n-root'].choices[0].later,
      tree.nodes['n-root'].symptoms,
      tree.events[2].trigger,
      tree.nodes['n-A'].evidence,
    ];
    for (const s of samples) expect(scanBundle(plant(`x("${s.replace(/"/g, '\\"')}")`), tree).length, s).toBeGreaterThan(0);
  });

  it('finds design structure, answer-key code, node ids and the tree file itself', () => {
    for (const leak of ['designMeta', 'diagnosisCatalog', 'buildAnswerKey', 'applyAction', 'new-leaky', 'memoryLeak', 'const id="n-root"', 'x="n-DDA"']) {
      expect(scanBundle(plant(`var q='${leak}';`), tree).length, leak).toBeGreaterThan(0);
    }
    expect(scanBundle(plant('{}', 'assets/grafana_incident_tree_v2.json'), tree).join('\n')).toContain('the design file itself');
  });

  it('finds words that say the data is made up', () => {
    for (const s of ['This data is simulated', 'powered by the telemetry-sim', 'synthetic traffic']) expect(scanBundle(plant(`x("${s}")`), tree).length, s).toBeGreaterThan(0);
  });

  it('refuses an empty dist rather than passing it', () => {
    expect(scanBundle(mkdtempSync(join(tmpdir(), 'bundle-empty-')), tree).join('\n')).toContain('build first');
  });

  it.skipIf(!existsSync(join(root, 'dist', 'index.html')))('the real dist/ is clean', () => {
    expect(scanBundle(join(root, 'dist'), tree)).toEqual([]);
  });
});
