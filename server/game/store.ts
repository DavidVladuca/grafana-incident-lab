// The game in progress, saved to a file so that a restart of the dev server does not lose the player's place.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Verdict } from '../../src/game/diagnose.ts';
import type { GamePhase } from '../../src/game/session.ts';
import { PATH, type Action } from './path.ts';

export interface SavedGame {
  version: 3;
  runId: string;
  startedAtMs: number;
  /** Index into PATH. */
  step: number;
  phase: GamePhase;
  /** When each incident began, up to the open one. */
  openedAtMs: number[];
  finishedAtMs: number | null;
  /** Everything the player did, for the end screen. */
  reports: { incidentId: string; diagnosisId: string; verdict: Verdict; atMs: number }[];
  repairs: { incidentId: string; action: Action; fromNode: string; toNode: string; atMs: number }[];
  /** Times the player marked an incident as resolved before it was. */
  earlyCalls: { incidentId: string; atMs: number }[];
  /** When each incident was confirmed as resolved. */
  resolutions: { incidentId: string; atMs: number }[];
}

export interface Store {
  load(): SavedGame | null;
  save(game: SavedGame): void;
}

const PHASES: GamePhase[] = ['investigating', 'choosing', 'recovering', 'resolved', 'finished'];

function isSavedGame(value: unknown): value is SavedGame {
  const g = value as Partial<SavedGame> | null;
  return (
    !!g &&
    g.version === 3 &&
    typeof g.runId === 'string' &&
    Number.isInteger(g.step) &&
    g.step! >= 0 &&
    g.step! < PATH.length &&
    PHASES.includes(g.phase!) &&
    [g.openedAtMs, g.reports, g.repairs, g.earlyCalls, g.resolutions].every(Array.isArray) &&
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
