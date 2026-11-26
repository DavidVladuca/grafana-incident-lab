// Types of the game controller's HTTP API, shared by the controller (which builds the responses) and the lab (which
// reads them). Types only: the lab imports nothing else from src/sim, so no answer-key code reaches the browser.
// Environment-neutral: no DOM, no Node imports.

import type { SystemState } from './contract.ts';

export type Phase = 'preparing' | 'diagnosing' | 'choosing' | 'settling' | 'holding' | 'verification' | 'recurrence' | 'finished' | 'error';

/** What the player is told about a submitted diagnosis. */
export type PlayerVerdict = 'primary' | 'real-not-root' | 'wrong';

export interface FeedbackEntry {
  diagnosis: string;
  verdict: PlayerVerdict;
  message: string;
}

export interface ChoiceView {
  /** `c1`..`c4`, sent back to POST /game/action. */
  id: string;
  title: string;
}

export interface NoGameView {
  running: false;
  phase: null;
  runId: null;
}

/** Everything a player may see while the game runs. No answer keys, health, tiers, node IDs or design notes. */
export interface RunningGameView {
  running: true;
  gameId: string;
  /** The `lab.run_id` of the current run: the run filter on every player dashboard. */
  runId: string;
  phase: Phase;
  /** ISO time at which a timed phase (preparing, holding, verification, recurrence) ends; null when the end is not known. */
  phaseEndsAt: string | null;
  error: string | null;
  /** Incident number, 1..3. The title and the brief come from the lab (src/data/briefs.ts). */
  incident: { number: number };
  /** The diagnosis catalog: category → entries. */
  catalog: Record<string, string[]>;
  diagnosis: { attempts: number; solved: boolean; feedback: FeedbackEntry[] };
  /** The four offered actions, once the root cause is found and until one is applied. */
  choices: ChoiceView[] | null;
  report: { available: true } | null;
}

export type GameView = NoGameView | RunningGameView;

export interface DiagnosisResult {
  verdict: PlayerVerdict;
  message: string;
  solved: boolean;
  game: GameView;
}

export interface ReportIssueRow {
  id: string;
  label: string;
  severity: 'none' | 'minor' | 'major' | 'critical';
}

export interface IncidentReport {
  number: number;
  name: string;
  diagnosis: {
    attempts: number;
    firstTry: boolean;
    solvedWith: string | null;
    secondariesFound: string[];
    rootCause: string[];
    trueSecondaries: string[];
  };
  action: { title: string; actionId: string; summary: string } | null;
}

/** The final report: only available once the game is over, and the only place where the answers appear. */
export interface Report {
  gameId: string;
  runId: string;
  health: 'Outage' | 'Degraded' | 'Stable with debt' | 'Resilient';
  verification: ReportIssueRow[];
  recurrence: ReportIssueRow[];
  finalState: SystemState;
  incidents: IncidentReport[];
  totals: { attempts: number; firstTrySuccesses: number; secondariesFound: number };
  durationSec: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Customer view: what customers experience right now, from the request metrics of the current run (Prometheus).
// Only catalogue metrics are used; nothing here exposes pods, pools or anything from the simulator's runtime.

export interface RouteExperience {
  route: string;
  requestsPerSec: number;
  /** 2xx share of the requests in the window. */
  successRatio: number;
  /** 5xx share. */
  serverErrorRatio: number;
  /** 429 share. */
  throttledRatio: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface CustomerView {
  runId: string;
  /** ISO time of the newest sample used. */
  at: string;
  routes: RouteExperience[];
  ordersPerMin: number;
  /** Share of payment attempts that failed or timed out. */
  paymentFailureRatio: number;
}

export type CustomerResponse = { running: false } | ({ running: true } & CustomerView);

/** Routes the shop uses, in the order customers meet them. */
export const SHOP_ROUTES = ['/api/products', '/api/products/{id}/availability', '/api/cart', '/api/checkout'] as const;
export type ShopRoute = (typeof SHOP_ROUTES)[number];
