// What the game server (server/game) tells the lab about the game in progress. It holds only what the player may
// know at this point: the repairs appear once the problem has been identified, and nothing says which one is right.
import type { Verdict } from './diagnose.ts';

/**
 * Report the problem, pick a repair, watch it take effect and mark it as resolved, then continue to the next
 * incident; after the last one: finished.
 */
export type GamePhase = 'investigating' | 'choosing' | 'recovering' | 'resolved' | 'finished';

/**
 * After a call that came too early, the lab pauses "Mark as resolved" this long, and the game counts no further early
 * call on that incident within it.
 */
export const EARLY_CALL_PAUSE_SEC = 15;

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

export interface IncidentDebrief {
  title: string;
  /** Name of the cause the player found. */
  cause: string;
  /** Every report that counted, in order. */
  reports: { label: string; verdict: Verdict }[];
  firstTry: boolean;
  /** Names of the real but secondary problems the player reported. */
  closeCauses: string[];
  /** Title of the applied repair. */
  action: string;
  /** From the incident opening to the correct report. */
  toDiagnosisSec: number;
  /** From the repair to the player's confirmed recovery. */
  toRecoverySec: number;
  earlyCalls: number;
  /** The shop's requests while the incident was open; null when the metrics could not be read. */
  requests: { total: number; failed: number } | null;
}

/** The result of a finished game. */
export interface Debrief {
  runId: string;
  startedAtMs: number;
  finishedAtMs: number;
  incidents: IncidentDebrief[];
  /** The design's rating of the player's side of the system where the game ended. */
  rating: string;
  /** What the design says is still at risk. */
  risks: string[];
  /** The payment provider is still degraded, which the rating does not cover. */
  providerStillSlow: boolean;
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
  /** Set once the game is finished. */
  debrief: Debrief | null;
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
