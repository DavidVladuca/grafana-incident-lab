// Sends a report to be graded. The verdict and its texts come from the game server (server/game): the browser never
// holds the answers, only the feedback for what the player has actually picked.
import { request } from './api';

export type Verdict = 'correct' | 'close' | 'wrong';

export interface FeedbackItem {
  /** Short lead-in, e.g. the dashboard and panel to open. */
  label?: string;
  text: string;
}

export interface FeedbackSection {
  title: string;
  items: FeedbackItem[];
}

export interface DiagnosisFeedback {
  diagnosisId: string;
  verdict: Verdict;
  headline: string;
  summary: string;
  sections: FeedbackSection[];
}

export const submitDiagnosis = (incidentId: string, diagnosisId: string) =>
  request<DiagnosisFeedback>('/diagnosis', { incidentId, diagnosisId });
