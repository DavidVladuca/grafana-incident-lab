// Fetch wrapper for the game controller (:4500). The lab talks to the controller only, and only receives the
// player-safe views defined in src/sim/api-types.ts.

import type { CustomerResponse, DiagnosisResult, GameView, Report } from '../sim/api-types';

export const CONTROLLER_URL: string = import.meta.env.VITE_CONTROLLER_URL ?? 'http://localhost:4500';
export const GRAFANA_URL: string = import.meta.env.VITE_GRAFANA_URL ?? 'http://localhost:3000';

export class ControllerError extends Error {
  /** HTTP status, or 0 when the controller could not be reached at all. */
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(CONTROLLER_URL + path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new ControllerError(0, 'The game controller is not reachable.');
  }
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ControllerError(res.status, json.error ?? `Request failed (HTTP ${res.status})`);
  return json as T;
}

export const controller = {
  game: () => call<GameView>('GET', '/game'),
  customer: () => call<CustomerResponse>('GET', '/game/customer'),
  report: () => call<Report>('GET', '/game/report'),
  start: () => call<GameView>('POST', '/game/start', {}),
  stop: () => call<GameView>('POST', '/game/stop', {}),
  diagnose: (diagnosis: string) => call<DiagnosisResult>('POST', '/game/diagnosis', { diagnosis }),
  act: (choice: string) => call<GameView>('POST', '/game/action', { choice }),
};

/** The player home dashboard, scoped to the current run. */
export function grafanaHomeUrl(runId: string): string {
  return `${GRAFANA_URL}/d/wg-overview/wintergear-overview?var-run=${encodeURIComponent(runId)}`;
}
