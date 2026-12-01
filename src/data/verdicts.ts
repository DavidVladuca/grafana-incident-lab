import type { HealthVerdict } from '../game/session';

/** The verdict on a closed incident, as the player reads it. */
export const healthVerdictNames: Record<HealthVerdict, string> = {
  stable: 'Stable',
  'partly-stable': 'Partly stable',
  'still-failing': 'Still failing',
};

/** The words around a verdict: it covers a fixed stretch of time after the action, whenever the incident is closed. */
export const closedText = {
  /** Heads the readings behind the verdict. */
  readings: 'The 15 minutes after your action',
  /** Before the verdict. */
  verdict: 'The shop over those 15 minutes',
};
