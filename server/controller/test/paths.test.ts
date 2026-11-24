// The 64-path test: every root-to-leaf path of the incident tree, replayed with applyAction and scored with score().
// It never edits or special-cases the design. Where the design contradicts itself the case is listed in
// KNOWN_FAILURES (and in "Design issues" in docs/plans/step-3-game-engine.md); a known failure that starts passing
// fails the test, so the list cannot go stale.

import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, type SystemState } from '../../../src/sim/contract.ts';
import { ACTIONS, TITLE_TO_ACTION, actionForTitle, applyAction, diffStates, type ActionId } from '../../../src/sim/actions.ts';
import { score } from '../../../src/sim/scoring.ts';
import { tree } from './tree.ts';

const states = tree.designMeta.states;

interface Step {
  from: string;
  to: string;
  title: string;
  action: ActionId;
}
interface Path {
  label: string;
  nodes: string[];
  steps: Step[];
  leaf: string;
}

function walk(id: string, nodes: string[], steps: Step[], out: Path[]): void {
  const node = tree.nodes[id];
  if (!node) throw new Error(`missing node ${id}`);
  if (node.choices.length === 0) {
    out.push({ label: steps.map((s) => s.action).join(' → '), nodes: [...nodes, ], steps: [...steps], leaf: id });
    return;
  }
  for (const c of node.choices) walk(c.target, [...nodes, c.target], [...steps, { from: id, to: c.target, title: c.title, action: actionForTitle(c.title) }], out);
}

const paths: Path[] = [];
walk('n-root', ['n-root'], [], paths);

/** Cases where the design's own data contradicts itself. Key: "<leaf id> <check>"; value: why. Empty means none found. */
const KNOWN_FAILURES: Record<string, string> = {};

/** Step errors keyed like "<leaf> step <n> <from>→<to>". */
function checkPath(p: Path): string[] {
  const errors: string[] = [];
  let acc: SystemState = INITIAL_STATE;
  p.steps.forEach((st, i) => {
    const where = `${p.leaf} step ${i + 1} ${st.from}→${st.to} (${st.action})`;
    // 1. From the design's own parent state: one rule application must give the design's child state.
    const fromDesign = diffStates(states[st.to]!, applyAction(states[st.from]!, st.action));
    if (fromDesign.length) errors.push(`${where}, from the design parent: ${fromDesign.join('; ')}`);
    // 2. Replayed from INITIAL_STATE through every earlier action: must stay on the design's states.
    acc = applyAction(acc, st.action);
    const replay = diffStates(states[st.to]!, acc);
    if (replay.length) errors.push(`${where}, replayed from INITIAL_STATE: ${replay.join('; ')}`);
  });
  const leafNode = tree.nodes[p.leaf]!;
  const got = score(acc).tier;
  if (got !== leafNode.health) errors.push(`${p.leaf} health: design ${leafNode.health}, score() ${got}`);
  return errors;
}

describe('the 64 paths', () => {
  it('there are exactly 64 root-to-leaf paths of three actions each, all ending in distinct leaves', () => {
    expect(paths).toHaveLength(64);
    expect(new Set(paths.map((p) => p.leaf)).size).toBe(64);
    for (const p of paths) expect(p.steps).toHaveLength(3);
  });

  it('every step reproduces designMeta.states, every leaf scores to its health (all mismatches reported)', () => {
    const all = paths.flatMap(checkPath);
    const unexpected = all.filter((e) => !Object.keys(KNOWN_FAILURES).some((k) => e.startsWith(k)));
    const stale = Object.keys(KNOWN_FAILURES).filter((k) => !all.some((e) => e.startsWith(k)));
    const failedPaths = new Set(all.map((e) => e.split(' ')[0]));
    const lines = [
      `${paths.length} paths walked, ${paths.length - failedPaths.size} fully consistent, ${failedPaths.size} with mismatches`,
      ...Object.entries(KNOWN_FAILURES).map(([k, why]) => `known failure ${k}: ${why}`),
    ];
    console.log(lines.join('\n'));
    expect(unexpected, 'unexpected mismatches').toEqual([]);
    expect(stale, 'known failures that no longer fail').toEqual([]);
  });

  it('prints the 64 paths with their final tier', () => {
    const rows = paths.map((p) => `${p.leaf.padEnd(7)} ${score(p.steps.reduce((s, st) => applyAction(s, st.action), INITIAL_STATE)).tier.padEnd(17)} ${p.steps.map((s) => s.action).join(' → ')}`);
    console.log(rows.join('\n'));
    expect(rows).toHaveLength(64);
  });

  it('merged nodes (mergeHistory / mergedInto) have identical normalized states and health', () => {
    expect(tree.mergeHistory.length).toBeGreaterThan(0);
    const mergedFlags = Object.values(tree.nodes).filter((n) => n.mergedInto).map((n) => `${n.id}→${n.mergedInto}`).sort();
    const history = tree.mergeHistory.flatMap((m) => m.pairs.map((p) => `${p.source}→${p.target}`)).sort();
    expect(mergedFlags).toEqual(history);
    for (const m of tree.mergeHistory) {
      for (const pair of m.pairs) {
        expect(diffStates(states[pair.target]!, states[pair.source]!), `${pair.source} vs ${pair.target}`).toEqual([]);
        expect(tree.nodes[pair.source]!.health, `${pair.source} vs ${pair.target}`).toBe(tree.nodes[pair.target]!.health);
      }
    }
  });

  it('both ways into the merged state (C→B and D→A) are reachable through different actions and agree', () => {
    const viaC = paths.find((p) => p.nodes.slice(0, 3).join() === 'n-root,n-C,n-CB')!;
    const viaD = paths.find((p) => p.nodes.slice(0, 3).join() === 'n-root,n-D,n-DA')!;
    const stateOf = (p: Path) => p.steps.slice(0, 2).reduce((s, st) => applyAction(s, st.action), INITIAL_STATE);
    expect(diffStates(stateOf(viaC), stateOf(viaD))).toEqual([]);
    expect(viaC.steps[0]!.action).not.toBe(viaD.steps[0]!.action);
  });
});

describe('action mapping table', () => {
  it('prints ActionId → player title → raw tree titles, and the merges', () => {
    const rows = Object.keys(ACTIONS).map((id) => {
      const titles = Object.entries(TITLE_TO_ACTION).filter(([, a]) => a === id).map(([t]) => t);
      return `${id.padEnd(22)} ${ACTIONS[id as ActionId].title}\n${titles.map((t) => `${' '.repeat(23)}· ${t}`).join('\n')}${titles.length > 1 ? `\n${' '.repeat(23)}(merged: ${titles.length} titles)` : ''}`;
    });
    console.log(rows.join('\n'));
    expect(rows.length).toBe(Object.keys(ACTIONS).length);
  });
});
