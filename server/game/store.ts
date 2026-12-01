// The game in progress, saved to a file so that a restart of the dev server does not lose the player's place.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Verdict } from '../../src/game/diagnose.ts';
import type { GamePhase, HealthVerdict } from '../../src/game/session.ts';
import type { Health } from './health.ts';
import { STAGES, type Action } from './path.ts';

export interface SavedGame {
  version: 7;
  /** The run the game is on now. */
  runId: string;
  /** Every run of the game, in order, and when it became the game's. */
  runs: { runId: string; atMs: number }[];
  startedAtMs: number;
  /** The design node of the open incident. */
  node: string;
  /** Its place in the game, from 0 (the node's stage). */
  step: number;
  phase: GamePhase;
  /** When each incident began, up to the open one. */
  openedAtMs: number[];
  finishedAtMs: number | null;
  /** Everything the player did, for the end screen. */
  reports: { incidentId: string; diagnosisId: string; verdict: Verdict; atMs: number }[];
  repairs: { incidentId: string; action: Action; fromNode: string; toNode: string; atMs: number }[];
  /** Times the player tried to close an incident before it could be. */
  earlyCalls: { incidentId: string; atMs: number }[];
  /** When the shop was first seen to work again after a repair, for the incidents where it did. */
  recoveries: { incidentId: string; atMs: number }[];
  /**
   * When each incident was closed, with the verdict on its repair and the reading of the 15 minutes after it; whether it
   * was watched live or skipped; and the run, from when, that holds the incident as it ended.
   */
  closures: { incidentId: string; atMs: number; verdict: HealthVerdict; health: Health; how: 'live' | 'skipped'; runId: string; fromMs: number }[];
}

export interface Store {
  load(): SavedGame | null;
  save(game: SavedGame): void;
}

const PHASES: GamePhase[] = ['investigating', 'choosing', 'recovering', 'closed', 'finished'];

function isSavedGame(value: unknown): value is SavedGame {
  const g = value as Partial<SavedGame> | null;
  return (
    !!g &&
    g.version === 7 &&
    typeof g.node === 'string' &&
    typeof g.runId === 'string' &&
    Number.isInteger(g.step) &&
    g.step! >= 0 &&
    g.step! < STAGES.length &&
    PHASES.includes(g.phase!) &&
    [g.runs, g.openedAtMs, g.reports, g.repairs, g.earlyCalls, g.recoveries, g.closures].every(Array.isArray) &&
    g.openedAtMs!.length === g.step! + 1
  );
}

export function fileStore(file: string): Store {
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
      try {
        const game: unknown = JSON.parse(text);
        if (isSavedGame(game)) return game;
      } catch {
        /* reported below */
      }
      console.warn(`Ignoring the saved game in ${file}: it cannot be read.`);
      return null;
    },
    save(game) {
      // Written beside the file and moved over it, so a crash cannot leave half a game.
      writeFileSync(`${file}.tmp`, JSON.stringify(game, null, 2));
      renameSync(`${file}.tmp`, file);
    },
  };
}
