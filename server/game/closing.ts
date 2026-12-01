// When can an incident be closed? The change must be in effect and the shop must have looked the same for a while; after
// a longest wait it can be closed whatever the signals do, so no game gets stuck. The verdict it closes with is not read
// at that moment: it covers the 15 minutes after the repair (expected.ts), and the readings shown with it are those of
// the same 15 minutes. Rules: docs/plans/step-5-all-paths.md, Stages M and V.
import type { HealthReading } from '../../src/game/session.ts';
import { inEffect, type Change, type Sources } from './effects.ts';
import { NO_HEALTH, readHealth, readWindow, verdictOf, type Health, type HealthVerdict } from './health.ts';

/** How long the change must have been in effect, with the same verdict and no container restart. */
export const SETTLE_SEC = 60;
/** The verdict is read this often over that time. */
export const SAMPLE_SEC = 30;
/** After this long the incident can be closed whatever the signals do: the design's verification window. */
export const MAX_WAIT_SEC = 7 * 60;

/** Why an incident cannot be closed yet. Neither says anything about the verdict. */
export const WAITING = {
  'taking-effect': 'The change is still taking effect.',
  changing: 'The signals are still changing.',
} as const;

export interface ClosingState {
  /** The change is in effect and the signals have settled. */
  settled: boolean;
  canClose: boolean;
  /** Why it has not settled; null once it has. */
  waiting: keyof typeof WAITING | null;
  /** The shop now, and the verdict on it. */
  health: Health;
  verdict: HealthVerdict | null;
}

const restartsQuery = (runId: string) => {
  const series = `k8s_container_restarts{job="wintergear/shop-api",lab_run_id="${runId}"}[${SETTLE_SEC}s]`;
  return `sum(max_over_time(${series}) - min_over_time(${series})) or vector(0)`;
};

/** Settled: the change was in effect, the verdict the same and nothing restarted, all through the settle time. */
async function settling(sources: Sources, change: Change, nowMs: number, verdict: HealthVerdict | null): Promise<ClosingState['waiting']> {
  if (!(await inEffect(sources, change, nowMs))) return 'taking-effect';
  if (verdict === null || nowMs - change.appliedAtMs < SETTLE_SEC * 1000) return 'changing';
  if ((await sources.metrics.query(restartsQuery(change.runId), nowMs)) !== 0) return 'changing';
  for (let ago = SETTLE_SEC; ago > 0; ago -= SAMPLE_SEC) {
    const atMs = nowMs - ago * 1000;
    if (!(await inEffect(sources, change, atMs))) return 'changing';
    if (verdictOf(await readHealth(sources.metrics, change.runId, atMs)) !== verdict) return 'changing';
  }
  return null;
}

/**
 * Where the incident stands. Rejects when the telemetry cannot be read, except that after the longest wait only the
 * reading of the shop now is needed: trouble telling whether it has settled must not keep the incident open.
 */
export async function assessClosing(sources: Sources, change: Change, nowMs: number): Promise<ClosingState> {
  const health = await readHealth(sources.metrics, change.runId, nowMs);
  const verdict = verdictOf(health);
  const overdue = nowMs - change.appliedAtMs >= MAX_WAIT_SEC * 1000;
  const waiting = await settling(sources, change, nowMs, verdict).catch((error: unknown) => {
    if (!overdue) throw error;
    console.error(error);
    return 'changing' as const;
  });
  const settled = waiting === null;
  return { settled, canClose: settled || overdue, waiting, health, verdict };
}

/**
 * A history just written is read after a short wait, and again until its last minute has arrived. Measured on the live
 * stack, it is readable about half a second after the generator has written it; the waits only allow for a slow machine.
 */
export const WRITTEN_SETTLE_MS = 2_000;
export const WRITTEN_READ_EVERY_MS = 2_000;
export const WRITTEN_READS = 15;
/** A live run's newest samples may still be on their way to the stores for this long. */
export const INGEST_MS = 10_000;

/**
 * The 15 minutes after a repair, from a history just written. After a while it returns what could be read, or an empty
 * reading when the telemetry never answered: closing does not depend on it.
 */
export async function readWritten(metrics: Sources['metrics'], runId: string, appliedAtMs: number, sleep: (ms: number) => Promise<void>): Promise<Health> {
  await sleep(WRITTEN_SETTLE_MS);
  let latest = NO_HEALTH;
  for (let read = 1; ; read++) {
    const reading = await readWindow(metrics, runId, appliedAtMs).catch((error: unknown) => (console.error(error), null));
    if (reading) latest = reading.health;
    if (reading?.complete || read === WRITTEN_READS) return latest;
    await sleep(WRITTEN_READ_EVERY_MS);
  }
}

function percent(share: number): string {
  const value = 100 * share;
  return value > 0 && value < 0.1 ? 'under 0.1%' : `${value.toFixed(1)}%`;
}

/** The numbers behind a verdict, as the player reads them at closing. */
export function readingsOf({ failedCheckouts, serverErrors, checkoutSec, providerSec, rejectedCheckouts, restarts }: Health): HealthReading[] {
  const NONE = 'Not available';
  const failing = failedCheckouts === null || serverErrors === null ? null : Math.max(failedCheckouts, serverErrors);
  // A slow payment provider explains a slow checkout, so it is named when it is slow.
  const provider = providerSec !== null && providerSec >= 1 ? ` (payment call ${providerSec.toFixed(1)} s)` : '';
  return [
    { label: 'Failing, provider errors aside', value: failing === null ? NONE : percent(failing) },
    { label: 'Checkout latency, p95', value: checkoutSec === null ? NONE : `${checkoutSec.toFixed(1)} s${provider}` },
    { label: 'Checkouts rejected', value: rejectedCheckouts === null ? NONE : percent(rejectedCheckouts) },
    { label: 'Pods restarted', value: restarts === null ? NONE : String(Math.round(restarts)) },
  ];
}
