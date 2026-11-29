// CLI behind the sim:* npm scripts: node server/scripts/sim.mjs <up|down|run|state|scenario|status> [args]
// This is the only place besides the tests that reads grafana_incident_tree_FINAL_ARCHITECTURE.json: the generator itself
// never looks at design node IDs. `state <nodeId>` is a dev helper that loads a node's state and PUTs it.
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { composeFile, ensureEnv, envFile, loadEnv, endpoints } from './lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [cmd, ...rest] = process.argv.slice(2);

function opt(name) {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
}
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));

ensureEnv();
const env = loadEnv();
const base = `http://127.0.0.1:${env.SIM_PORT}`;

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  } catch (e) {
    console.error(`Cannot reach the generator at ${base} (${e.cause?.code ?? e.message}). Start it with npm run sim:up or npm run sim:dev.`);
    process.exit(1);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`HTTP ${res.status}:`, JSON.stringify(json, null, 2));
    process.exit(1);
  }
  return json;
}

function loadDesignState(arg) {
  if (existsSync(resolve(arg))) return JSON.parse(readFileSync(resolve(arg), 'utf8'));
  const design = JSON.parse(readFileSync(join(root, 'grafana_incident_tree_FINAL_ARCHITECTURE.json'), 'utf8'));
  const s = design.designMeta.states[arg];
  if (!s) {
    console.error(`No design node "${arg}" and no file of that name. Try n-root, n-A, n-AA, ...`);
    process.exit(2);
  }
  return s;
}

function docker(args) {
  const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', composeFile, '--profile', 'sim', ...args], { stdio: 'inherit' });
  if (r.error) {
    console.error(`Could not run docker: ${r.error.message}. Is Docker Desktop installed and running?`);
    process.exit(1);
  }
  return r.status ?? 1;
}

switch (cmd) {
  case 'up': {
    try {
      const r = await fetch(endpoints(env)['otel-collector'], { signal: AbortSignal.timeout(3000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch {
      console.error('The collector is not reachable. Start the observability stack first: npm run obs:up');
      process.exit(1);
    }
    const s = docker(['up', '-d', 'telemetry-sim']);
    if (s !== 0) process.exit(s);
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
        if (r.ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) {
        console.error('telemetry-sim did not become healthy in 90 s. Check: docker logs incidentlab-telemetry-sim-1');
        process.exit(1);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    console.log(`telemetry-sim is up: control API at ${base}`);
    break;
  }
  case 'down':
    process.exit(docker(['rm', '-sf', 'telemetry-sim']));
  case 'run': {
    const body = {};
    if (opt('seed') !== undefined) body.seed = /^\d+$/.test(opt('seed')) ? Number(opt('seed')) : opt('seed');
    if (opt('state')) body.state = loadDesignState(opt('state'));
    if (opt('preset')) body.scenario = opt('preset');
    if (opt('backfill') !== undefined) body.backfillMinutes = Number(opt('backfill'));
    if (opt('lead') !== undefined) body.leadMinutes = Number(opt('lead'));
    console.log(JSON.stringify(await call('POST', '/run', body), null, 2));
    break;
  }
  case 'state': {
    if (!positional[0]) {
      console.error('usage: sim:state <nodeId | file.json>');
      process.exit(2);
    }
    const out = await call('PUT', '/state', loadDesignState(positional[0]));
    console.log(`Applied ${positional[0]} to run ${out.runId}. Planned transitions:`);
    for (const t of out.transitions) console.log(`  - ${t.kind}: ${t.description} (${t.fields.join(', ')}; ~${t.durationSec}s)`);
    if (!out.transitions.length) console.log('  (none: the state was already in effect)');
    break;
  }
  case 'scenario': {
    if (!positional[0]) {
      console.error('usage: sim:scenario <baseline|incident-1|incident-2|incident-3|verification|recurrence>');
      process.exit(2);
    }
    console.log(JSON.stringify(await call('POST', `/scenario/preset/${encodeURIComponent(positional[0])}`), null, 2));
    break;
  }
  case 'status':
    console.log(JSON.stringify(await call('GET', '/state'), null, 2));
    break;
  default:
    console.error('usage: sim.mjs <up|down|run|state|scenario|status>');
    process.exit(2);
}
