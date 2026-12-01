// Proposes a verdict for every repair of the design, as the game would measure it: the repair's 15-minute aftermath is
// written offline (no lab services needed), read as closing reads it, and judged by server/game/health.ts. Each repair is
// measured with the seed a game uses for that incident and with three others, and the proposals are written to
// docs/audit/proposed-verdicts.md for review. Nothing in the game reads them: a verdict counts once it is agreed and
// entered in server/game/expected.ts. Fails when a measurement disagrees with an agreed verdict.
// Usage: node server/scripts/propose-verdicts.mjs   (about half an hour, two processes at once)
import { fork } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OfflineStore } from '../../test/lab/offline-metrics.ts';
import { AGREED } from '../game/expected.ts';
import { readWindow, verdictOf } from '../game/health.ts';
import { seedOf, SKIP_AFTER_MIN, skipRun } from '../game/history.ts';
import { ACTIONS, readDesign, repair, situationOf } from '../game/path.ts';
import { Runner } from '../sim/runner.ts';
import { VirtualClock } from '../sim/util/clock.ts';

const script = fileURLToPath(import.meta.url);
const root = join(dirname(script), '..', '..');
const design = readDesign(join(root, 'grafana_incident_tree_FINAL_ARCHITECTURE.json'));
/** The seed of the history a game writes at the close of an incident (the first four are start, close, next, close), or one fixed seed. */
const SEEDS = [{ name: 'game', of: (stage) => seedOf(2 * stage + 1) }, ...[42, 7, '42-2'].map((seed) => ({ name: String(seed), of: () => seed }))];

const repairs = Object.entries(design.nodes).flatMap(([node, n]) =>
  (n.choices ?? []).map((choice, i) => ({ node, stage: n.stage, action: ACTIONS[i], title: choice.title })),
);

/** One seed's reading of every repair. */
async function measure(seed) {
  const results = [];
  for (const [i, { node, stage, action }] of repairs.entries()) {
    const clock = new VirtualClock(Date.UTC(2026, 10, 23, 12));
    const store = new OfflineStore();
    const runner = new Runner({ endpoint: 'http://127.0.0.1:1', clock, sink: store });
    const runId = `r-propose-${i}`;
    store.begin(runId);
    const state = design.designMeta.states[node];
    const run = skipRun(situationOf(design, node), stage === 0, state, repair(design, { node }, action).state, seed.of(stage));
    const started = await runner.start({ ...run, runId });
    runner.stop();
    if (!started.ok) throw new Error(`${node} ${action}: ${started.errors.join('; ')}`);
    const { health } = await readWindow(store.prometheus(() => clock.now()), runId, clock.now() - SKIP_AFTER_MIN * 60_000);
    results.push({ node, action, health });
    process.stdout.write(`seed ${seed.name}: ${i + 1}/${repairs.length}\r`);
  }
  return results;
}

/** Whether the verdict would change with a quarter more or less failing, rejected or delay: another seed could. */
function close(h) {
  const verdict = verdictOf(h);
  const provider = h.providerSec ?? 0;
  return [0.75, 1.25].some((by) =>
    [
      { ...h, failedCheckouts: h.failedCheckouts * by, serverErrors: h.serverErrors * by },
      { ...h, rejectedCheckouts: h.rejectedCheckouts * by },
      { ...h, checkoutSec: h.checkoutSec === null ? null : provider + (h.checkoutSec - provider) * by },
    ].some((changed) => verdictOf(changed) !== verdict),
  );
}

const SHORT = { stable: 'S', 'partly-stable': 'P', 'still-failing': 'F' };
const show = (v) => SHORT[v] ?? '?';
const percent = (x) => `${(100 * x).toFixed(x < 0.1 ? 1 : 0)}%`;

function report(bySeed) {
  const rows = repairs.map((r, i) => {
    const readings = bySeed.map((results) => results[i].health);
    const verdicts = readings.map(verdictOf);
    const [game] = readings;
    const flags = [];
    if (new Set(verdicts).size > 1) flags.push('seeds differ');
    if (readings.some(close)) flags.push('near a limit');
    return {
      ...r,
      verdicts,
      agreed: AGREED[r.node]?.[ACTIONS.indexOf(r.action)],
      note: `${percent(Math.max(game.failedCheckouts, game.serverErrors))} failing, ${percent(game.rejectedCheckouts)} rejected, checkout p95 ${(game.checkoutSec ?? 0).toFixed(1)} s, ${Math.round(game.restarts)} restarts`,
      flags,
    };
  });

  const open = rows.filter((r) => !r.agreed);
  const flagged = open.filter((r) => r.flags.length);
  let out = `# Proposed verdicts for the repairs not agreed yet

Made by \`node server/scripts/propose-verdicts.mjs\`: each repair's 15-minute aftermath, written offline and read as closing reads it (the mean of minutes 2 to 15 after the repair, rules of \`server/game/health.ts\`). **Proposals only**: a verdict counts once agreed and entered in \`server/game/expected.ts\`. The same measurement is held to the ${rows.length - open.length} agreed repairs.

- **S** Stable, **P** Partly stable, **F** Still failing.
- **Game** is the seed a game uses for that incident's closing history, then the seeds ${SEEDS.slice(1).map((s) => s.name).join(', ')}.
- **Proposed** is the verdict most seeds give; the game's own counts when they tie.
- **Check** marks the ${flagged.length} ${flagged.length === 1 ? 'proposal' : 'proposals'} worth a look: the seeds differ, or a reading lies near a limit.
- The numbers are the game's seed.

`;
  const proposed = (r) => {
    const count = (v) => r.verdicts.filter((x) => x === v).length;
    return r.verdicts.reduce((best, v) => (count(v) > count(best) ? v : best), r.verdicts[0]);
  };
  for (const stage of [0, 1, 2]) {
    if (!open.some((r) => r.stage === stage)) continue;
    out += `## Incident ${stage + 1}\n\n| Node | Action | Proposed | Game / 42 / 7 / 42-2 | Reading | Check |\n|---|---|---|---|---|---|\n`;
    for (const r of open.filter((r) => r.stage === stage)) {
      out += `| \`${r.node}\` | ${r.action} ${r.title} | ${show(proposed(r))} | ${r.verdicts.map(show).join(' ')} | ${r.note} | ${r.flags.join(', ')} |\n`;
    }
    out += '\n';
  }
  writeFileSync(join(root, 'docs', 'audit', 'proposed-verdicts.md'), out);
  console.log(`${open.length} proposals (${flagged.length} to check) written to docs/audit/proposed-verdicts.md`);
  const totals = open.reduce((m, r) => ({ ...m, [show(proposed(r))]: (m[show(proposed(r))] ?? 0) + 1 }), {});
  console.log('proposed:', Object.entries(totals).map(([k, v]) => `${k}: ${v}`).join(', '));

  const wrong = rows.filter((r) => r.agreed && r.verdicts.some((v) => v !== r.agreed));
  if (wrong.length) {
    console.error(`These disagree with agreed verdicts: ${wrong.map((r) => `${r.node} ${r.action} (${r.verdicts.map(show).join(' ')})`).join(', ')}`);
    process.exitCode = 1;
  }
}

const [, , seedName, outFile] = process.argv;
if (seedName) {
  writeFileSync(outFile, JSON.stringify(await measure(SEEDS.find((s) => s.name === seedName))));
} else {
  const dir = mkdtempSync(join(tmpdir(), 'verdicts-'));
  try {
    const of = (seed) => join(dir, `${seed.name}.json`);
    const run = (seed) =>
      new Promise((resolve, reject) => {
        fork(script, [seed.name, of(seed)]).on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`seed ${seed.name} ended with ${code}`))));
      });
    // Two at a time: each holds a run's telemetry in memory.
    for (let i = 0; i < SEEDS.length; i += 2) await Promise.all(SEEDS.slice(i, i + 2).map(run));
    report(SEEDS.map((seed) => JSON.parse(readFileSync(of(seed), 'utf8'))));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
