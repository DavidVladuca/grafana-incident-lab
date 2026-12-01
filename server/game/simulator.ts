// The game's side of the generator's control API (server/sim/api.ts). Only the game server calls these: apart from
// /health, the answers describe the system's real configuration and never reach the player's browser.
import type { SystemState } from '../../src/sim/contract.ts';

export interface NewRun {
  seed: number | string;
  state: SystemState;
  scenario: string;
  backfillMinutes: number;
  /** The changes the history makes, oldest first (server/sim/runner.ts). */
  steps: { atMinutesAgo: number; state?: SystemState; scenario?: string }[];
}

export interface Simulator {
  /** The current run, and whether it is emitting. Rejects when the generator cannot be reached. */
  health(): Promise<{ running: boolean; runId: string | null }>;
  /** How far the history of a run being started has got, from 0 to 1; null when none is being written. */
  progress(): Promise<number | null>;
  /** Starts a new run and returns its ID. Takes a while: the history is generated first. */
  startRun(run: NewRun): Promise<string>;
  applyState(state: SystemState): Promise<void>;
  applyScenario(preset: string): Promise<void>;
}

const TIMEOUT_MS = 10_000;
const HEALTH_TIMEOUT_MS = 2_000;
/** Writing a history: up to 25 minutes at five times the traffic, which a busy machine takes minutes over. */
const START_TIMEOUT_MS = 180_000;

export function httpSimulator(baseUrl: string): Simulator {
  const request = (method: string, path: string, body?: unknown, timeoutMs = TIMEOUT_MS) =>
    fetch(baseUrl + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

  const call = async (method: string, path: string, body?: unknown, timeoutMs?: number) => {
    const res = await request(method, path, body, timeoutMs);
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
    return json;
  };

  return {
    async health() {
      // A stopped generator answers 503 with the same body.
      const body = (await (await request('GET', '/health', undefined, HEALTH_TIMEOUT_MS)).json()) as { status?: string; runId?: string | null };
      return { running: body.status === 'ok', runId: body.runId ?? null };
    },
    async progress() {
      const body = (await (await request('GET', '/health', undefined, HEALTH_TIMEOUT_MS)).json()) as { writing?: number | null };
      return typeof body.writing === 'number' ? body.writing : null;
    },
    async startRun(run) {
      const { runId } = await call('POST', '/run', run, START_TIMEOUT_MS);
      if (typeof runId !== 'string') throw new Error('POST /run returned no run ID');
      return runId;
    },
    async applyState(state) {
      await call('PUT', '/state', state);
    },
    async applyScenario(preset) {
      await call('POST', `/scenario/preset/${encodeURIComponent(preset)}`);
    },
  };
}
