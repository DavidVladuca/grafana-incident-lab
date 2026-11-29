// Grades a reported diagnosis. The design JSON decides the verdict (primary: correct; present secondary or trigger:
// close; anything else: wrong, see designMeta.diagnosisSchema); server/game/feedback holds the words.
import { readFileSync } from 'node:fs';
import type { DiagnosisFeedback, Verdict } from '../../src/game/diagnose.ts';
import { incident01 } from './feedback/incident-01.ts';

interface Design {
  designMeta: { diagnosisDefinitions: Record<string, unknown> };
  nodes: Record<string, { diagnosis: { primaryIds: string[]; presentSecondaryIds?: string[]; triggers?: string[] } }>;
}

/** The incidents that can be graded so far: the design node each one starts from, and its texts. */
const incidents: Record<string, { node: string; feedback: typeof incident01 }> = {
  'incident-01': { node: 'n-root', feedback: incident01 },
};

export function createGrader(designFile: string) {
  const design = JSON.parse(readFileSync(designFile, 'utf8')) as Design;

  /** null for an incident or diagnosis that does not exist. */
  return (incidentId: string, diagnosisId: string): DiagnosisFeedback | null => {
    if (!Object.hasOwn(incidents, incidentId) || !Object.hasOwn(design.designMeta.diagnosisDefinitions, diagnosisId)) return null;
    const { node, feedback } = incidents[incidentId];
    const { primaryIds, presentSecondaryIds = [], triggers = [] } = design.nodes[node].diagnosis;
    const verdict: Verdict = primaryIds.includes(diagnosisId)
      ? 'correct'
      : [...presentSecondaryIds, ...triggers].includes(diagnosisId)
        ? 'close'
        : 'wrong';
    const authored = feedback[verdict](diagnosisId);
    if (!authored) throw new Error(`No ${verdict} feedback for ${diagnosisId} in ${incidentId}`);
    return { diagnosisId, verdict, ...authored };
  };
}
