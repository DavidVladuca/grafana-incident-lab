import type { HealthVerdict } from '../game/session';

/** The verdict on a closed incident, as the player reads it. */
export const healthVerdictNames: Record<HealthVerdict, string> = {
  stable: 'Stable',
  'partly-stable': 'Partly stable',
  'still-failing': 'Still failing',
};

/** How good a result is, which the end screen shows by colour (and by an icon, so colour is never the only signal). */
export type Tone = 'good' | 'fine' | 'warn' | 'bad' | 'neutral';

export const verdictTone: Record<HealthVerdict, Tone> = {
  stable: 'good',
  'partly-stable': 'warn',
  'still-failing': 'bad',
};

/** The design's ratings of the player's side of the system (`assessment.localTier`); test/lab/diagnoses.test.ts holds this list to the design. */
export const ratingTone: Record<string, Tone> = {
  Resilient: 'good',
  'Stable with debt': 'fine',
  Degraded: 'warn',
  Outage: 'bad',
};

/** A rating the table does not know stays readable, in neutral grey. */
export const toneOfRating = (rating: string): Tone => ratingTone[rating] ?? 'neutral';

/** The words around a verdict: it covers a fixed stretch of time after the action, whenever the incident is closed. */
export const closedText = {
  /** Heads the readings behind the verdict. */
  readings: 'The 15 minutes after your action',
  /** Before the verdict. */
  verdict: 'The shop over those 15 minutes',
};
