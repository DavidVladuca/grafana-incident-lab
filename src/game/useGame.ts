// The game as the lab sees it. The game server holds it; this follows it, so a reload finds the same place.
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyAction, closeIncident, continueGame, fetchGame, skipAhead, startGame } from './api';
import type { ActionResponse, CloseResponse, Game, GameResponse } from './session';

const POLL_MS = 3000;
/** While a history is being written, the bar follows it more closely. */
const WRITING_POLL_MS = 1000;

export interface GameState {
  /** undefined until the first answer; null when no game has been started. */
  game: Game | null | undefined;
  starting: boolean;
  startError: string | null;
  /** Starts a new game. Resolves to whether it did. */
  start: () => Promise<boolean>;
  /** An action, a call or Continue is on its way, or why the last one failed. */
  changing: boolean;
  changeError: string | null;
  /** These resolve to the server's answer, or to null when the request failed. */
  apply: (optionId: string) => Promise<ActionResponse | null>;
  close: () => Promise<CloseResponse | null>;
  skip: () => Promise<CloseResponse | null>;
  proceed: () => Promise<GameResponse | null>;
  refresh: () => Promise<void>;
}

// fetch throws its own errors with technical messages; the game server's refusals are written for the player.
const explain = (error: unknown, otherwise: string) => (error instanceof Error && error.name === 'Error' ? error.message : otherwise);

export function useGame(): GameState {
  const [game, setGame] = useState<Game | null | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
  // Answers can arrive out of order; only one that was asked for later than the last one shown may replace it.
  const asked = useRef(0);
  const shown = useRef(0);
  // Polling is quick while the server writes a history (or is asked to), and `kick` polls at once.
  const quick = useRef(false);
  const calls = useRef(0);
  const kick = useRef<() => void>(() => {});

  const follow = useCallback(async <T extends GameResponse>(ask: () => Promise<T>) => {
    const turn = ++asked.current;
    const response = await ask();
    if (turn >= shown.current) {
      shown.current = turn;
      quick.current = !!response.game?.writing || calls.current > 0;
      setGame(response.game);
    }
    return response;
  }, []);

  const refresh = useCallback(async () => {
    try {
      await follow(fetchGame);
    } catch {
      // The dev server is away for a moment (a restart, say): keep what is on screen and ask again.
    }
  }, [follow]);

  // While a game is starting, the server still answers with the old one.
  useEffect(() => {
    if (starting) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      window.clearTimeout(timer);
      await refresh();
      if (!stopped) timer = window.setTimeout(poll, quick.current ? WRITING_POLL_MS : POLL_MS);
    };
    kick.current = () => void poll();
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [starting, refresh]);

  const start = useCallback(async () => {
    setStarting(true);
    setStartError(null);
    setChangeError(null);
    try {
      await follow(startGame);
      return true;
    } catch (error) {
      setStartError(explain(error, 'The game could not be started.'));
      return false;
    } finally {
      setStarting(false);
    }
  }, [follow]);

  const change = useCallback(
    async <T extends GameResponse>(ask: () => Promise<T>) => {
      setChanging(true);
      setChangeError(null);
      // A call may start writing a history: look at once and then often, so the progress shows from the start.
      calls.current++;
      quick.current = true;
      window.setTimeout(() => kick.current(), 400);
      try {
        return await follow(ask);
      } catch (error) {
        setChangeError(explain(error, 'The game server did not answer. Try again.'));
        await refresh();
        return null;
      } finally {
        calls.current--;
        setChanging(false);
      }
    },
    [follow, refresh],
  );
  const apply = useCallback((optionId: string) => change(() => applyAction(optionId)), [change]);
  const close = useCallback(() => change(closeIncident), [change]);
  const skip = useCallback(() => change(skipAhead), [change]);
  const proceed = useCallback(() => change(continueGame), [change]);

  return { game, starting, startError, start, changing, changeError, apply, close, skip, proceed, refresh };
}
