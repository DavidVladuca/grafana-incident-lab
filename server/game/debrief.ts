// The result of a finished game, for the end screen: what the player did, what it cost customers, and what is still at
// risk. Facts come from the saved game and the metrics; the risks and the rating are the design's reference assessment
// of where the path ends, which nothing here simulates. There is deliberately no single score.
import type { Debrief, IncidentDebrief } from '../../src/game/session.ts';
import { readingsOf } from './closing.ts';
import { stories } from './content.ts';
import type { Metrics } from './metrics.ts';
import { repair, STAGES, type Design } from './path.ts';
import type { SavedGame } from './store.ts';

/** Requests of the shop between two moments, and how many of them failed; null when the metrics cannot be read. */
async function requestsBetween(metrics: Metrics, runId: string, fromMs: number, toMs: number): Promise<IncidentDebrief['requests']> {
  const window = `${Math.max(1, Math.round((toMs - fromMs) / 1000))}s`;
  const count = (extra: string) => `sum(increase(http_server_request_duration_seconds_count{job="wintergear/shop-api",lab_run_id="${runId}"${extra}}[${window}]))`;
  try {
    const [total, failed] = await Promise.all([metrics.query(count(''), toMs), metrics.query(`${count(',error_type!=""')} or vector(0)`, toMs)]);
    return total === null || failed === null ? null : { total: Math.round(total), failed: Math.round(failed) };
  } catch (error) {
    console.error(error);
    return null;
  }
}

export async function debriefOf(game: SavedGame, design: Design, metrics: Metrics): Promise<Debrief> {
  const label = (id: string) => design.designMeta.diagnosisDefinitions[id].label;
  const seconds = (fromMs: number, toMs: number) => Math.max(0, Math.round((toMs - fromMs) / 1000));

  const incidents = await Promise.all(
    game.openedAtMs.map(async (_, i): Promise<IncidentDebrief> => {
      const { incidentId } = STAGES[i];
      const mine = <T extends { incidentId: string }>(list: T[]) => list.filter((entry) => entry.incidentId === incidentId);
      const reports = mine(game.reports);
      // A finished game has found, repaired and closed every incident.
      const found = reports.find((r) => r.verdict === 'correct')!;
      const applied = mine(game.repairs)[0];
      const closed = mine(game.closures)[0];
      const openedAtMs = game.openedAtMs[i];
      return {
        title: stories[applied.fromNode].title,
        cause: label(found.diagnosisId),
        reports: reports.map((r) => ({ label: label(r.diagnosisId), verdict: r.verdict })),
        firstTry: reports[0].verdict === 'correct',
        closeCauses: [...new Set(reports.filter((r) => r.verdict === 'close').map((r) => label(r.diagnosisId)))],
        action: repair(design, { node: applied.fromNode }, applied.action).title,
        toDiagnosisSec: seconds(openedAtMs, found.atMs),
        toCloseSec: seconds(applied.atMs, closed.atMs),
        skipped: closed.how === 'skipped',
        review: { runId: closed.runId, fromMs: closed.fromMs, toMs: closed.atMs },
        verdict: closed.verdict,
        readings: readingsOf(closed.health),
        earlyCalls: mine(game.earlyCalls).length,
        requests: await requestsBetween(metrics, closed.runId, closed.fromMs, closed.atMs),
      };
    }),
  );

  const { assessment } = design.nodes[game.repairs.at(-1)!.toNode];
  if (!assessment) throw new Error(`The design has no assessment for ${game.repairs.at(-1)!.toNode}`);
  return {
    runId: game.runId,
    startedAtMs: game.startedAtMs,
    finishedAtMs: game.finishedAtMs!,
    incidents,
    rating: assessment.localTier,
    risks: assessment.recurrenceIssues.map((issue) => issue.explanation),
    providerStillSlow: assessment.customerImpact.externalProviderStillDegraded,
  };
}
