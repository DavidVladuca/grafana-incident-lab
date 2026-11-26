// CLI behind the game:* npm scripts: node server/scripts/game.mjs <up|down|play> [options]
//   up      start the game-controller container (profile `game`; expects obs:up and sim:up first, or real:up with --backend real)
//             --backend sim|real   which backend the controller drives (default sim); see docs/backend-api.md
//   down    stop it
//   play    play one game through the controller's HTTP API and print a transcript
//             --choices c1,c1,c1        the choice picked in each incident (default: the path that ends Resilient)
//             --diagnoses "a|b|c"       the primary diagnosis per incident (default matches the default path)
//             --noise                   first submit a wrong and a real-but-not-root diagnosis in each incident
// Zero dependencies. This helper only talks to the controller's HTTP API.
import { spawnSync } from 'node:child_process';
import { composeFile, ensureEnv, envFile, loadEnv } from './lib.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const opt = (name) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : undefined;
};

ensureEnv();
const env = loadEnv();
const base = `http://127.0.0.1:${env.CONTROLLER_PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backend = opt('backend') ?? 'sim';
if (!['sim', 'real'].includes(backend)) {
  console.error('--backend must be sim or real');
  process.exit(2);
}
// the controller runs in Docker on the stack network: the kind node is on it too, and publishes lab-operator on its node port
const BACKEND = { sim: { url: 'http://telemetry-sim:4400', hostPort: env.SIM_PORT, start: 'npm run sim:up' }, real: { url: 'http://prod-control-plane:30410', hostPort: 4410, start: 'npm run real:up' } }[backend];

function docker(args) {
  const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', composeFile, '--profile', 'game', ...args], { stdio: 'inherit', env: { ...process.env, BACKEND_URL: BACKEND.url } });
  if (r.error) {
    console.error(`Could not run docker: ${r.error.message}. Is Docker Desktop installed and running?`);
    process.exit(1);
  }
  return r.status ?? 1;
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(130000) });
  } catch (e) {
    console.error(`Cannot reach the game controller at ${base} (${e.cause?.code ?? e.message}). Start it with npm run game:up.`);
    process.exit(1);
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const stamp = () => new Date().toISOString().slice(11, 19);
const say = (line) => console.log(`[${stamp()}] ${line}`);
const show = (title, data) => {
  console.log(`\n>>> ${title}`);
  console.log(JSON.stringify(data, null, 2));
};

switch (cmd) {
  case 'up': {
    // a backend that was just started needs a moment (the real one is reached through the kind node's port)
    let reachable = false;
    for (let i = 0; i < 20 && !reachable; i++) {
      try {
        reachable = (await fetch(`http://127.0.0.1:${BACKEND.hostPort}/health`, { signal: AbortSignal.timeout(3000) })).ok;
      } catch {
        /* not yet */
      }
      if (!reachable) await sleep(1500);
    }
    if (!reachable) {
      console.error(`The ${backend} backend is not reachable on port ${BACKEND.hostPort}. Start it first: npm run obs:up, then ${BACKEND.start}`);
      process.exit(1);
    }
    const s = docker(['up', '-d', 'game-controller']);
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
        console.error('game-controller did not become healthy in 90 s. Check: docker logs incidentlab-game-controller-1');
        process.exit(1);
      }
      await sleep(1000);
    }
    console.log(`game-controller is up: API at ${base}, backend ${backend} (${BACKEND.url})`);
    break;
  }
  case 'down':
    process.exit(docker(['rm', '-sf', 'game-controller']));
  case 'play': {
    const choices = (opt('choices') ?? 'c1,c1,c1').split(',');
    const diagnoses = (opt('diagnoses') ?? 'Retained request objects / memory leak|Missing composite index|External call inside DB transaction').split('|');
    const noise = rest.includes('--noise');

    show('POST /game/start', (await call('POST', '/game/start', {})).json);
    for (let i = 0; i < 3; i++) {
      for (;;) {
        const g = (await call('GET', '/game')).json;
        if (g.phase === 'diagnosing') break;
        await sleep(1000);
      }
      const g = (await call('GET', '/game')).json;
      say(`incident ${g.incident.number}`);
      say(`run ${g.runId}`);
      if (noise) {
        for (const wrong of ['Redis outage', i === 0 ? 'Replica churn / restart loop' : 'Unbounded DB pool wait']) {
          const r = (await call('POST', '/game/diagnosis', { diagnosis: wrong })).json;
          say(`diagnosis "${wrong}" -> ${r.verdict}: ${r.message}`);
        }
        const locked = await call('POST', '/game/action', { choice: choices[i] });
        say(`action before the root cause is found -> HTTP ${locked.status}: ${locked.json.error}`);
      }
      const r = (await call('POST', '/game/diagnosis', { diagnosis: diagnoses[i] })).json;
      say(`diagnosis "${diagnoses[i]}" -> ${r.verdict}: ${r.message}`);
      const offered = r.game.choices;
      say(`choices: ${offered.map((c) => `${c.id}) ${c.title}`).join(' | ')}`);
      const picked = offered.find((c) => c.id === choices[i]);
      say(`taking ${picked.id}: ${picked.title}`);
      await call('POST', '/game/action', { choice: picked.id });
      let last = '';
      for (;;) {
        const now = (await call('GET', '/game')).json;
        const label = `${now.phase}${now.phaseEndsAt ? ` (until ${now.phaseEndsAt.slice(11, 19)})` : ''}`;
        if (label !== last) say(`phase: ${label}`);
        last = label;
        if (now.phase === 'diagnosing' || now.phase === 'finished' || now.phase === 'error') break;
        await sleep(2000);
      }
    }
    const final = await call('GET', '/game/report');
    show(`GET /game/report (HTTP ${final.status})`, final.json);
    break;
  }
  default:
    console.error('usage: game.mjs <up|down|play> [--choices c1,c1,c1] [--diagnoses "a|b|c"] [--noise]');
    process.exit(2);
}
