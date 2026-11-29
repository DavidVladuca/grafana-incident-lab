// What the game server (server/game) tells the lab about the game in progress. It holds only what the player may
// know at this point: the repairs appear once the problem has been identified, and nothing says which one is right.
import type { Verdict } from './diagnose.ts';

/**
 * Report the problem, pick a repair, watch it take effect and mark it as resolved, then continue to the next
 * incident; after the last one: finished.
 */
export type GamePhase = 'investigating' | 'choosing' | 'recovering' | 'resolved' | 'finished';

/** Whether the running simulation is still the one this game started. */
export type SimulationStatus = 'ok' | 'lost' | 'unreachable';

export interface GameOption {
  /** Identifies a position in the list, not the design's action. */
  id: string;
  title: string;
  /** What it changes; empty where not written yet. */
  description: string;
}

export interface Review {
  initials: string;
  color: string;
  rating: number; // 1–5
  minutesAgo: number;
  text: string;
}

/** The open incident as the player reads about it. */
export interface Incident {
  title: string;
  summary: string;
  impact: string;
  reported: string;
  affects: string;
  /** Newest first; more arrive while the incident goes on. */
  reviews: Review[];
}

/** How to see in Grafana that the applied repair works. */
export interface Recovery {
  summary: string;
  /** Where to look, and what should be seen there. */
  checks: { label: string; text: string }[];
}

/** An incident confirmed as resolved. */
export interface Outcome {
  /** The signals that show it. */
  proof: string[];
  /** What comes next; null after the last incident. */
  next: string | null;
}

export interface Game {
  runId: string;
  incidentId: string;
  incidentNumber: number;
  incidentCount: number;
  incident: Incident;
  phase: GamePhase;
  /** The problems reported on the current incident, each once, in the order last reported. */
  reports: { diagnosisId: string; verdict: Verdict }[];
  /** null until the problem has been identified. */
  options: GameOption[] | null;
  appliedOptionId: string | null;
  /** Set once a repair has been applied. */
  recovery: Recovery | null;
  /** Set once the incident is resolved. */
  outcome: Outcome | null;
  /** The trouble is over for customers: the shop works again. */
  mended: boolean;
  simulation: SimulationStatus;
}

export interface GameResponse {
  /** null when no game has been started. */
  game: Game | null;
}

export interface ActionResponse extends GameResponse {
  /** false for a repair that does nothing yet: the game is unchanged. */
  applied: boolean;
}

export interface ResolveResponse extends GameResponse {
  resolved: boolean;
  /** Why not yet: the signals that have not settled. */
  unsettled: string[];
}
