// Grades a reported diagnosis. The design JSON decides the verdict (primary: correct; present secondary or trigger:
// close; anything else: wrong, see designMeta.diagnosisSchema); server/game/feedback holds the words, by design node.
import type { DiagnosisFeedback, Verdict } from '../../src/game/diagnose.ts';
import { nA } from './feedback/n-A.ts';
import { nAA } from './feedback/n-AA.ts';
import { nRoot } from './feedback/n-root.ts';
import type { Authored } from './feedback/texts.ts';
import { readDesign } from './path.ts';

type Texts = Record<Verdict, (diagnosisId: string) => Authored | undefined>;

/** By design node. */
const texts: Record<string, Texts> = { 'n-root': nRoot, 'n-A': nA, 'n-AA': nAA };

export const hasFeedback = (node: string): boolean => Object.hasOwn(texts, node);

export function createGrader(designFile: string) {
  const design = readDesign(designFile);

  /** null for a node or diagnosis that does not exist, or a node without feedback texts. */
  return (node: string, diagnosisId: string): DiagnosisFeedback | null => {
    if (!hasFeedback(node) || !design.nodes[node] || !Object.hasOwn(design.designMeta.diagnosisDefinitions, diagnosisId)) return null;
    const { primaryIds, presentSecondaryIds = [], triggers = [] } = design.nodes[node].diagnosis;
    const verdict: Verdict = primaryIds.includes(diagnosisId)
      ? 'correct'
      : [...presentSecondaryIds, ...triggers].includes(diagnosisId)
        ? 'close'
        : 'wrong';
    const authored = texts[node][verdict](diagnosisId);
    if (!authored) throw new Error(`No ${verdict} feedback for ${diagnosisId} in ${node}`);
    return { diagnosisId, verdict, ...authored };
  };
}
