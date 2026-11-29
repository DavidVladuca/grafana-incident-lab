// The shape of an incident's feedback texts. Which verdict a diagnosis gets comes from the design JSON; only the
// words are here. Rules: a close or wrong text never names the answer, and every claim about the telemetry must match
// what the generator emits for that incident. Panel names are those of server/scripts/build-player-dashboards.mjs.
import type { FeedbackItem, FeedbackSection } from '../../../src/game/diagnose.ts';

export interface Authored {
  headline: string;
  summary: string;
  sections: FeedbackSection[];
}

export interface IncidentTexts {
  correct: Authored;
  /** By diagnosis ID, for each one the design calls close. */
  close: Record<string, Authored>;
  /** Where to go after any wrong answer. */
  lookElsewhere: FeedbackItem[];
  /** Why each wrong answer does not fit, and how to see that in Grafana. */
  ruledOut: Record<string, FeedbackItem>;
}

export function feedbackFor({ correct, close, lookElsewhere, ruledOut }: IncidentTexts) {
  return {
    correct: (): Authored => correct,
    close: (diagnosisId: string): Authored | undefined => close[diagnosisId],
    wrong: (diagnosisId: string): Authored | undefined => {
      const reason = ruledOut[diagnosisId];
      return (
        reason && {
          headline: 'Not this one: look somewhere else',
          summary: 'The telemetry does not support this as the cause of the incident.',
          sections: [
            { title: 'Why it does not fit', items: [reason] },
            { title: 'Where to look instead', items: lookElsewhere },
          ],
        }
      );
    },
  };
}
