// The lab's connection to the game: polls the controller (game view every 2 s, customer view every 5 s while a game
// runs), builds the live reviews from the customer view, and exposes the player's commands.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CustomerView, DiagnosisResult, GameView, Report, RunningGameView } from '../sim/api-types';
import { controller } from './client';
import { newReviews, detectSymptoms, type Review } from './reviews';

const GAME_POLL_MS = 2000;
const CUSTOMER_POLL_MS = 5000;
const MAX_REVIEWS = 10;
const REVIEW_MAX_AGE_MS = 25 * 60_000;

export interface GameApi {
  /** Latest game view; null until the first answer. */
  view: GameView | null;
  /** The running game, or null. */
  game: RunningGameView | null;
  customer: CustomerView | null;
  reviews: Review[];
  report: Report | null;
  /** True while the controller cannot be reached. */
  down: boolean;
  /** When the current incident was first seen by this browser (ms since epoch). */
  incidentSince: number | null;
  /** Titles of the actions applied in this game, by incident number. */
  applied: Record<number, string>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  diagnose: (name: string) => Promise<DiagnosisResult>;
  act: (choiceId: string) => Promise<void>;
}

export function useGame(): GameApi {
  const [view, setView] = useState<GameView | null>(null);
  const [down, setDown] = useState(false);
  const [customer, setCustomer] = useState<CustomerView | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [report, setReport] = useState<Report | null>(null);
  const [incidentSince, setIncidentSince] = useState<number | null>(null);
  const [applied, setApplied] = useState<Record<number, string>>({});

  const game = view && view.running ? view : null;
  const gameId = game?.gameId ?? null;
  const incidentNumber = game?.incident.number ?? null;
  const phase = game?.phase ?? null;

  // Poll the game view.
  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const v = await controller.game();
        if (!stopped) {
          setView(v);
          setDown(false);
        }
      } catch {
        if (!stopped) setDown(true);
      }
      if (!stopped) timer = window.setTimeout(tick, GAME_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);

  // A new game starts from scratch.
  useEffect(() => {
    setCustomer(null);
    setReviews([]);
    setReport(null);
    setApplied({});
  }, [gameId]);

  // The incident clock: when this browser first saw the incident (not while the system is still being made ready).
  const preparing = phase === 'preparing';
  useEffect(() => {
    setIncidentSince(incidentNumber === null || preparing ? null : Date.now());
  }, [gameId, incidentNumber, preparing]);

  // Poll the customer view and turn it into reviews.
  const tickRef = useRef(0);
  const unhealthyRef = useRef(false);
  const reviewsRef = useRef<Review[]>([]);
  reviewsRef.current = reviews;
  useEffect(() => {
    if (!gameId) return;
    tickRef.current = 0;
    unhealthyRef.current = false;
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const res = await controller.customer();
        if (!stopped && res.running) {
          setCustomer(res);
          const now = Date.now();
          const made = newReviews(res, { seed: gameId, tick: tickRef.current++, now, recentTexts: reviewsRef.current.slice(0, 6).map((r) => r.text), wasUnhealthy: unhealthyRef.current });
          unhealthyRef.current = detectSymptoms(res).length > 0;
          setReviews((prev) => [...made, ...prev].filter((r) => now - r.createdAt < REVIEW_MAX_AGE_MS).slice(0, MAX_REVIEWS));
        }
      } catch {
        // The customer view is optional: the lab keeps working and tries again.
      }
      if (!stopped) timer = window.setTimeout(tick, CUSTOMER_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [gameId]);

  // The final report, once the game is over.
  useEffect(() => {
    if (phase !== 'finished' || report) return;
    let cancelled = false;
    controller
      .report()
      .then((r) => !cancelled && setReport(r))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [phase, report]);

  const start = useCallback(async () => {
    const v = await controller.start();
    setReport(null);
    setView(v);
  }, []);

  const stop = useCallback(async () => {
    const v = await controller.stop();
    setView(v);
  }, []);

  const diagnose = useCallback(async (name: string) => {
    const result = await controller.diagnose(name);
    setView(result.game);
    return result;
  }, []);

  const act = useCallback(
    async (choiceId: string) => {
      const offered = game?.choices?.find((c) => c.id === choiceId);
      const number = game?.incident.number;
      const v = await controller.act(choiceId);
      if (offered && number) setApplied((a) => ({ ...a, [number]: offered.title }));
      setView(v);
    },
    [game],
  );

  return { view, game, customer, reviews, report, down, incidentSince, applied, start, stop, diagnose, act };
}
