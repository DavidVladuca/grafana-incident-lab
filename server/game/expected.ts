// The verdict of each repair: the shop over the 15 minutes after it (docs/plans/step-5-all-paths.md, Stage V), by design
// node, in the order A to D of the node's choices. The game closes an incident with these, so a node's repairs can be
// applied only once it has an entry. The all-paths test and `npm run sim:verdicts` hold the telemetry to them.
import type { HealthVerdict } from '../../src/game/session.ts';
import { ACTIONS, type Action } from './path.ts';

const S: HealthVerdict = 'stable';
const P: HealthVerdict = 'partly-stable';
const F: HealthVerdict = 'still-failing';

export const AGREED: Record<string, readonly [HealthVerdict, HealthVerdict, HealthVerdict, HealthVerdict]> = {
  'n-root': [S, S, S, S],
  'n-A': [S, S, S, P],
  'n-AA': [S, F, S, F],
};

export const agreedVerdict = (node: string, action: Action): HealthVerdict | undefined => AGREED[node]?.[ACTIONS.indexOf(action)];
