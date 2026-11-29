// Grades a reported diagnosis. The design JSON decides the verdict (primary: correct; present secondary or trigger:
// close; anything else: wrong, see designMeta.diagnosisSchema); server/game/feedback holds the words.
import type { DiagnosisFeedback, Verdict } from '../../src/game/diagnose.ts';
import { incident01 } from './feedback/incident-01.ts';
import { incident02 } from './feedback/incident-02.ts';
import { incident03 } from './feedback/incident-03.ts';
import type { Authored } from './feedback/texts.ts';
import { PATH, readDesign } from './path.ts';

type Texts = Record<Verdict, (diagnosisId: string) => Authored | undefined>;

const texts: Record<string, Texts> = { 'incident-01': incident01, 'incident-02': incident02, 'incident-03': incident03 };

export function createGrader(designFile: string) {
  const design = readDesign(designFile);

  /** null for an incident or diagnosis that does not exist. */
  return (incidentId: string, diagnosisId: string): DiagnosisFeedback | null => {
    const step = PATH.find((s) => s.incidentId === incidentId);
    if (!step || !Object.hasOwn(design.designMeta.diagnosisDefinitions, diagnosisId)) return null;
    const { primaryIds, presentSecondaryIds = [], triggers = [] } = design.nodes[step.node].diagnosis;
    const verdict: Verdict = primaryIds.includes(diagnosisId)
      ? 'correct'
      : [...presentSecondaryIds, ...triggers].includes(diagnosisId)
        ? 'close'
        : 'wrong';
    const authored = texts[incidentId][verdict](diagnosisId);
    if (!authored) throw new Error(`No ${verdict} feedback for ${diagnosisId} in ${incidentId}`);
    return { diagnosisId, verdict, ...authored };
  };
}
