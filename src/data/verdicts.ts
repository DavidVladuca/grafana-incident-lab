import type { HealthVerdict } from '../game/session';

/** The verdict on a closed incident, as the player reads it. 'unknown': there was nothing to judge. */
export const healthVerdictNames: Record<HealthVerdict | 'unknown', string> = {
  stable: 'Stable',
  'partly-stable': 'Partly stable',
  'still-failing': 'Still failing',
  unknown: 'Not available',
};
