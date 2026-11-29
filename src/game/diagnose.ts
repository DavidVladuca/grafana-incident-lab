// Sends a report to be graded. The verdict and its texts come from the game server (server/game): the browser never
// holds the answers, only the feedback for what the player has actually picked.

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

const TIMEOUT_MS = 5000;

export async function submitDiagnosis(incidentId: string, diagnosisId: string): Promise<DiagnosisFeedback> {
  const res = await fetch('/game/diagnosis', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ incidentId, diagnosisId }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`The report could not be checked (${res.status}).`);
  return (await res.json()) as DiagnosisFeedback;
}
