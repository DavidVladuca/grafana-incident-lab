// CLI behind the lab:* npm scripts: node server/scripts/lab.mjs <up|fresh|down> [--backend sim|real]
//   up      start everything a game needs: the observability stack, the backend and the game controller, then wait until
//           all of them are ready. Safe to run again. The backend is the telemetry generator (sim, the default) or the
//           real system on the kind cluster (real: needs a lot of Docker memory and several minutes the first time).
//           Only one backend runs: starting one stops the other (docs/backend-api.md).
//   fresh   wipe ALL telemetry (stack volumes), then start a clean lab. Run this before real play sessions: Explore
//           cannot be scoped to one game, so old runs would show up next to the current one.
//   down    stop the controller, the generator and the stack (keeps data).
// Zero dependencies. The lab UI itself is separate: npm run dev (http://localhost:5173).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { composeFile, ensureEnv, envFile, loadEnv } from './lib.mjs';

const cmd = process.argv[2];
const backendArg = process.argv.indexOf('--backend');
const backend = backendArg >= 0 ? process.argv[backendArg + 1] : 'sim';
if (!['sim', 'real'].includes(backend)) {
  console.error('--backend must be sim or real');
  process.exit(2);
}
const scripts = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));

ensureEnv();
const env = loadEnv();
const h = '127.0.0.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message) {
  console.error(message);
  process.exit(1);
}

function compose(args) {
  const profiles = ['--profile', 'observability', '--profile', 'sim', '--profile', 'game'];
  const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', composeFile, ...profiles, ...args], { stdio: 'inherit' });
  if (r.error) fail(`Could not run docker: ${r.error.message}. Is Docker Desktop installed and running?`);
  return r.status ?? 1;
}

function step(title, script, args) {
  console.log(`\n== ${title}`);
  const r = spawnSync(process.execPath, [scripts(script), ...args], { stdio: 'inherit' });
  if ((r.status ?? 1) !== 0) fail(`\n${title} failed. See the output above.`);
}

function dockerRunning() {
  const r = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (r.error || r.status !== 0) fail('Docker is not running. Start Docker Desktop and try again.');
}

async function waitFor(name, url, timeoutSec = 120) {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        console.log(`ready: ${name}`);
        return;
      }
    } catch {
      /* not up yet */
    }
    if (Date.now() > deadline) fail(`${name} did not become ready in ${timeoutSec} s (${url}).`);
    await sleep(1500);
  }
}

/** The other backend must not emit: two systems under the same service names would share the dashboards. */
async function stopOther() {
  if (backend === 'real') {
    console.log('\n== Stopping the telemetry generator');
    compose(['rm', '-sf', 'telemetry-sim']);
  } else {
    try {
      await fetch(`http://${h}:4410/stop`, { method: 'POST', signal: AbortSignal.timeout(5000) }); // the cluster stays up, without traffic
      console.log('\n== The real backend was stopped (its cluster stays up; npm run real:down removes it)');
    } catch {
      /* no cluster */
    }
  }
}

async function up() {
  dockerRunning();
  step('Observability stack', 'obs.mjs', ['up']);
  if (backend === 'real') {
    await stopOther();
    step('Real backend (kind cluster)', 'real.mjs', ['up']);
  } else {
    step('Telemetry generator', 'sim.mjs', ['up']);
    await stopOther();
  }
  step('Game controller', 'game.mjs', ['up', '--backend', backend]);
  console.log('\n== Waiting for everything');
  await waitFor('Grafana', `http://${h}:${env.GRAFANA_PORT}/api/health`);
  if (backend === 'real') await waitFor('lab-operator', `http://${h}:4410/health`);
  else await waitFor('telemetry generator', `http://${h}:${env.SIM_PORT}/health`);
  await waitFor('game controller', `http://${h}:${env.CONTROLLER_PORT}/health`);
  console.log(`
The lab services are ready (backend: ${backend}).
  Lab UI:   npm run dev, then open http://localhost:5173
  Grafana:  http://localhost:${env.GRAFANA_PORT} (players open it from the lab's Open Grafana button; admin login is in server/.env)
  Stop:     npm run lab:down`);
}

switch (cmd) {
  case 'up':
    await up();
    break;
  case 'fresh':
    dockerRunning();
    console.log('Wiping all telemetry and starting a clean lab...');
    if (compose(['down', '-v', '--remove-orphans']) !== 0) fail('Could not stop the lab services.');
    await up();
    break;
  case 'down':
    dockerRunning();
    await fetch(`http://${h}:4410/stop`, { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => {}); // the real backend's traffic, if a cluster is up
    process.exit(compose(['down']));
    break;
  default:
    console.error('usage: lab.mjs <up|fresh|down>');
    process.exit(2);
}
