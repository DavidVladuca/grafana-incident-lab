// The one path that is built so far (design route A -> A -> A), and what is read from the design JSON to play it.
// Everything about the system itself (states, diagnoses, repair titles and targets) stays in the design.
import { readFileSync } from 'node:fs';
import type { SystemState } from '../../src/sim/contract.ts';

export interface Step {
  incidentId: string;
  /** Design node the incident starts from. */
  node: string;
  /** Generator scenario preset of the incident. */
  scenario: string;
  /** Fixed mixed order in which the design's four repairs are listed. */
  order: readonly Action[];
}

/** The design numbers the repairs of a node A to D, in the order of its `choices`. */
export const ACTIONS = ['A', 'B', 'C', 'D'] as const;
export type Action = (typeof ACTIONS)[number];

/** The only repair that does something so far. */
export const BUILT_ACTION: Action = 'A';

export const PATH: readonly Step[] = [
  { incidentId: 'incident-01', node: 'n-root', scenario: 'incident-1', order: ['C', 'A', 'D', 'B'] },
  { incidentId: 'incident-02', node: 'n-A', scenario: 'incident-2', order: ['B', 'D', 'C', 'A'] },
  { incidentId: 'incident-03', node: 'n-AA', scenario: 'incident-3', order: ['A', 'C', 'B', 'D'] },
];

export interface Design {
  designMeta: { diagnosisDefinitions: Record<string, { label: string }>; states: Record<string, SystemState> };
  nodes: Record<
    string,
    {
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

/** A repair of an incident: its title, the node it leads to and that node's system state. */
export function repair(design: Design, step: Step, action: Action) {
  const choice = design.nodes[step.node]?.choices[ACTIONS.indexOf(action)];
  const state = choice && design.designMeta.states[choice.target];
  if (!choice || !state) throw new Error(`The design has no repair ${action} for ${step.node}`);
  return { title: choice.title, target: choice.target, state };
}
