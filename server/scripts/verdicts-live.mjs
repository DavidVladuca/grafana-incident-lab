// Closing the built repairs, checked against the running stack: each incident of the built path runs on its own generator
// (ports 4411 up, so the lab's run on SIM_PORT is untouched), a repair is applied after 4 minutes, and the game's own
// rules (server/game/closing.ts) say when it can be closed and with what verdict. Needs the observability stack
// (npm run obs:up); a full run of the 12 repairs takes about half an hour (more at once overloads the stores). Runs are named verdict-…, which the player
// dashboards hide.
// Usage: node server/scripts/verdicts-live.mjs [--parallel 2] ["n-A D" ...]
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessClosing, MAX_WAIT_SEC } from '../game/closing.ts';
import { readHealth, verdictOf } from '../game/health.ts';
import { loki, prometheus } from '../game/metrics.ts';
import { ACTIONS, PATH, readDesign, repair } from '../game/path.ts';
import { httpSimulator } from '../game/simulator.ts';
import { loadEnv } from './lib.mjs';

/** As agreed in docs/plans/step-5-all-paths.md; one letter per repair A to D: Stable, Partly stable, Failing. */
const AGREED = { 'n-root': 'SSSS', 'n-A': 'SSSP', 'n-AA': 'SFSF' };
const NAMES = { S: 'stable', P: 'partly-stable', F: 'still-failing' };
/** How long the incident has run when the repair is applied. */
const LEAD_MIN = 4;
const BACKFILL_MIN = 10;
/** The newest samples may still be on their way through the collector. */
const INGEST_MS = 15_000;
const POLL_MS = 15_000;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args.splice(i, 2)[1]) : fallback;
};
const parallel = option('parallel', 2);

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const env = loadEnv();
const design = readDesign(join(root, 'grafana_incident_tree_FINAL_ARCHITECTURE.json'));
const metrics = prometheus(`http://127.0.0.1:${env.PROMETHEUS_PORT}`);
const sources = { metrics, events: loki(`http://127.0.0.1:${env.LOKI_PORT}`) };

const all = PATH.flatMap((step) => ACTIONS.map((action) => ({ step, action, name: `${step.node} ${action}` })));
const unknown = args.filter((a) => !all.some((c) => c.name === a));
if (unknown.length) throw new Error(`unknown repair: ${unknown.join(', ')} (like "n-A D")`);
const cases = args.length ? all.filter((c) => args.includes(c.name)) : all;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const percent = (x) => (x === null ? '-' : `${(100 * x).toFixed(1)}%`);
const seconds = (x) => (x === null ? '-' : `${x.toFixed(2)} s`);
const line = (h) =>
  `checkouts failing ${percent(h.failedCheckouts)} (provider ${percent(h.providerFailures)}), rejected ${percent(h.rejectedCheckouts)}, ` +
  `5xx ${percent(h.serverErrors)}, checkout p95 ${seconds(h.checkoutSec)} (provider ${seconds(h.providerSec)}), ` +
  `waiting ${h.waiting?.toFixed(0) ?? '-'}, restarts ${h.restarts ?? '-'}, pods ${h.podsAvailable ?? '-'}`;

async function check({ step, action, name }, port) {
  const generator = spawn(process.execPath, [join(root, 'server', 'sim', 'main.ts')], {
    env: { ...process.env, SIM_PORT: String(port), SIM_AUTOSTART: '0', OTLP_ENDPOINT: `http://127.0.0.1:${env.OTLP_HTTP_PORT}` },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let doing = 'starting the run';
  try {
    await sleep(3000);
    const simulator = httpSimulator(`http://127.0.0.1:${port}`);
    const runId = `verdict-${step.node}-${action}-${Date.now()}`;
    // httpSimulator takes no run ID, and the run must not look like a game's.
    const started = await fetch(`http://127.0.0.1:${port}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ seed: 42, state: design.designMeta.states[step.node], scenario: step.scenario, backfillMinutes: BACKFILL_MIN, leadMinutes: LEAD_MIN, runId }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!started.ok) throw new Error(`run: ${started.status} ${await started.text()}`);
    await sleep(INGEST_MS);
    doing = 'reading the shop before the repair';
    const before = await readHealth(metrics, runId, Date.now() - INGEST_MS / 3);
    const next = repair(design, step, action).state;
    doing = 'applying the repair';
    await simulator.applyState(next);
    const change = { runId, prev: design.designMeta.states[step.node], next, appliedAtMs: Date.now() };

    // Asked as the game asks, until the incident can be closed.
    let state;
    let inEffectSec = null;
    let sec = 0;
    let unanswered = 0;
    doing = 'waiting to close';
    do {
      await sleep(POLL_MS);
      sec = (Date.now() - change.appliedAtMs) / 1000;
      // The game asks again after a query that got no answer, and so does this.
      try {
        state = await assessClosing(sources, change, Date.now());
      } catch (error) {
        unanswered++;
        if (sec >= MAX_WAIT_SEC + 60) throw error;
        continue;
      }
      if (inEffectSec === null && state.waiting !== 'taking-effect') inEffectSec = sec;
    } while (!state?.canClose && sec < MAX_WAIT_SEC + 60);

    const agreed = NAMES[AGREED[step.node][ACTIONS.indexOf(action)]];
    const ok = state.canClose && state.settled && state.verdict === agreed;
    const how = !state.canClose ? 'STUCK' : state.settled ? 'settled' : `longest wait (${state.waiting})`;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${state.verdict ?? 'no verdict'} (agreed ${agreed}), ${how} after ${(sec / 60).toFixed(1)} min, in effect seen at ${inEffectSec === null ? 'never' : `${(inEffectSec / 60).toFixed(1)} min`}`);
    console.log(`     at closing: ${line(state.health)}`);
    console.log(`     before:     ${verdictOf(before) ?? 'no verdict'}; ${line(before)}`);
    if (unanswered) console.log(`     ${unanswered} checks got no answer from the stores`);
    return ok;
  } catch (error) {
    console.log(`FAIL ${name}: ${doing}: ${error.message}`);
    return false;
  } finally {
    generator.kill();
  }
}

console.log(`${cases.length} repairs, ${parallel} at a time`);
const results = [];
for (let i = 0; i < cases.length; i += parallel) {
  results.push(...(await Promise.all(cases.slice(i, i + parallel).map((c, k) => check(c, 4411 + k)))));
}
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} did not settle with the agreed verdict` : `all ${results.length} repairs settled with the agreed verdict`);
process.exit(failed ? 1 : 0);
