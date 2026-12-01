// Requests to the game server. A refusal carries a message written for the player.
import type { ActionResponse, CloseResponse, GameResponse } from './session';

const TIMEOUT_MS = 5000;
/** Changing the simulation can take the game server a little longer. */
const CHANGE_TIMEOUT_MS = 20_000;
/** Starting a game, skipping ahead, closing an incident and opening the next one generate the history of a new run first. */
const START_TIMEOUT_MS = 240_000;

export async function request<T>(path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
  const res = await fetch(`/game${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `The game server answered ${res.status}.`);
  return json;
}

export const fetchGame = () => request<GameResponse>('');

export const startGame = () => request<GameResponse>('/start', {}, START_TIMEOUT_MS);

export const applyAction = (optionId: string) => request<ActionResponse>('/action', { optionId }, CHANGE_TIMEOUT_MS);

export const closeIncident = () => request<CloseResponse>('/close', {}, START_TIMEOUT_MS);

export const skipAhead = () => request<CloseResponse>('/skip', {}, START_TIMEOUT_MS);

export const continueGame = () => request<GameResponse>('/continue', {}, START_TIMEOUT_MS);
