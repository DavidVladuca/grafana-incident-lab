// Types for the parts of grafana_incident_tree_v2.json that the game logic and the controller read.
// The tree is the game script (offered choices, diagnosis answer key). It is never an input to telemetry-sim.

import type { SystemState } from './contract.ts';

export interface TreeChoice {
  title: string;
  immediate: string;
  later: string;
  notes: string;
  target: string;
}

export interface TreeNode {
  id: string;
  /** 0 = n-root, 1 and 2 = incidents 2 and 3 are offered here, 3 = leaf (final assessment). */
  stage: number;
  scenario: string;
  symptoms: string;
  rootCause: string;
  secondary: string;
  evidence: string;
  notes: string;
  outcome: string;
  health: string;
  mergedInto: string | null;
  choices: TreeChoice[];
}

export interface TreeEvent {
  name: string;
  trigger: string;
  objective: string;
}

export interface DesignTree {
  events: TreeEvent[];
  mergeHistory: { source: string; target: string; pairs: { source: string; target: string }[] }[];
  designMeta: {
    rules: string[];
    diagnosisCatalog: Record<string, string[]>;
    diagnosisKinds: Record<string, string[]>;
    states: Record<string, SystemState>;
    scoringEngine: { tiers: string; invariants: string[] };
  };
  nodes: Record<string, TreeNode>;
}

export const HEALTH_TIERS = ['Outage', 'Degraded', 'Stable with debt', 'Resilient'] as const;
export type HealthTier = (typeof HEALTH_TIERS)[number];
