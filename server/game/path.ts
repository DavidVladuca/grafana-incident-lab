// Where a game can be: a node of the design tree, read from the design JSON. A game starts at FIRST_NODE, and each
// repair leads to the node its choice targets. Everything about the system itself (states, diagnoses, repair titles and
// targets) stays in the design; what the player reads about a node is in content.ts and feedback/. What depends only on
// the incident's number (its traffic, and the ID the browser sees) is in STAGES.
import { readFileSync } from 'node:fs';
import type { SystemState } from '../../src/sim/contract.ts';

/** What an incident's number decides, whichever node it is. */
export interface Stage {
  /** The ID the browser knows the open incident by; it says nothing about the node. */
  incidentId: string;
  /** Generator scenario preset of the incident. */
  scenario: string;
  /** Preset of the traffic before the incident begins. */
  before: string;
  /**
   * How old the incident's story is when it opens, beyond the history's own lead: review times of the first incident
   * already count from a game that opens on it.
   */
  storyAgeAtOpenSec: number;
}

/** Indexed by the design's `stage` of a node. A node past the last one is where a game ends. */
export const STAGES: readonly Stage[] = [
  { incidentId: 'incident-01', scenario: 'incident-1', before: 'baseline', storyAgeAtOpenSec: 0 },
  // The sale has just begun, and the shop slows within a minute.
  { incidentId: 'incident-02', scenario: 'incident-2', before: 'baseline', storyAgeAtOpenSec: 360 },
  // The sale goes on, until the payment provider slows down.
  { incidentId: 'incident-03', scenario: 'incident-3', before: 'incident-2', storyAgeAtOpenSec: 360 },
];

export const FIRST_NODE = 'n-root';

/** An incident: a design node, with what its number decides. */
export interface Situation extends Stage {
  node: string;
  /** Its place in the game, from 0; the design's stage. */
  index: number;
}

/** The design numbers the repairs of a node A to D, in the order of its `choices`. */
export const ACTIONS = ['A', 'B', 'C', 'D'] as const;
export type Action = (typeof ACTIONS)[number];

export interface Design {
  designMeta: { diagnosisDefinitions: Record<string, { label: string }>; states: Record<string, SystemState> };
  nodes: Record<
    string,
    {
      stage: number;
      diagnosis: { primaryIds: string[]; presentSecondaryIds?: string[]; triggers?: string[] };
      choices: { title: string; target: string }[];
      /** On the nodes a game ends at: the reference assessment. */
      assessment?: {
        localTier: string;
        recurrenceIssues: { explanation: string }[];
        customerImpact: { externalProviderStillDegraded: boolean };
      };
    }
  >;
}

export const readDesign = (designFile: string) => JSON.parse(readFileSync(designFile, 'utf8')) as Design;

/** The incident a node is, or null when the node is where a game ends (or not in the design). */
export function situationOf(design: Design, node: string): Situation | null {
  const index = design.nodes[node]?.stage;
  const stage = index === undefined ? undefined : STAGES[index];
  return stage ? { ...stage, node, index } : null;
}

/** A repair of an incident: its title, the node it leads to and that node's system state. */
export function repair(design: Design, at: { node: string }, action: Action) {
  const choice = design.nodes[at.node]?.choices[ACTIONS.indexOf(action)];
  const state = choice && design.designMeta.states[choice.target];
  if (!choice || !state) throw new Error(`The design has no repair ${action} for ${at.node}`);
  return { title: choice.title, target: choice.target, state };
}
