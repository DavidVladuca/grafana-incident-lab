// The game in progress, saved to a file so that a restart of the dev server does not lose the player's place.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Verdict } from '../../src/game/diagnose.ts';
import type { GamePhase, HealthVerdict } from '../../src/game/session.ts';
import type { Health } from './health.ts';
import { PATH, type Action } from './path.ts';

export interface SavedGame {
  version: 4;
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
  /** Times the player tried to close an incident before it could be. */
  earlyCalls: { incidentId: string; atMs: number }[];
  /** When the shop was first seen to work again after a repair, for the incidents where it did. */
  recoveries: { incidentId: string; atMs: number }[];
  /** When each incident was closed, with the verdict on the shop and the reading behind it. */
  closures: { incidentId: string; atMs: number; verdict: HealthVerdict | null; health: Health }[];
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
    g.version === 4 &&
    typeof g.runId === 'string' &&
    Number.isInteger(g.step) &&
    g.step! >= 0 &&
    g.step! < PATH.length &&
    PHASES.includes(g.phase!) &&
    [g.openedAtMs, g.reports, g.repairs, g.earlyCalls, g.recoveries, g.closures].every(Array.isArray) &&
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
