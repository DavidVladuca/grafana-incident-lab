// CLI behind the lab:* npm scripts: node server/scripts/lab.mjs <up|fresh|down>
//   up      start the services the lab needs: the observability stack and the telemetry generator, then wait until
//           both answer. Safe to run again.
//   fresh   DELETE all stored telemetry and Grafana state, then start a clean lab. Run this before a real play
//           session: Explore cannot be limited to one run, so older runs would show up next to the current one.
//   down    stop both (keeps data).
// Zero dependencies. The lab UI itself is separate: npm run dev (http://localhost:5173).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { composeFile, ensureEnv, envFile, loadEnv } from './lib.mjs';

const cmd = process.argv[2];
const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));

ensureEnv();
const env = loadEnv();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(message) {
  console.error(message);
  process.exit(1);
}

function dockerRunning() {
  const r = spawnSync('docker', ['info'], { stdio: 'ignore' });
  if (r.error || r.status !== 0) fail('Docker is not running. Start Docker Desktop and try again.');
}

function compose(args) {
  const base = ['compose', '--env-file', envFile, '-f', composeFile, '--profile', 'observability', '--profile', 'sim'];
  return spawnSync('docker', [...base, ...args], { stdio: 'inherit' }).status ?? 1;
}

function step(title, file, args) {
  console.log(`\n== ${title}`);
  const r = spawnSync(process.execPath, [script(file), ...args], { stdio: 'inherit' });
  if (r.status !== 0) fail(`\n${title} failed. See the output above.`);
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

async function up() {
  step('Observability stack', 'obs.mjs', ['up']);
  step('Telemetry generator', 'sim.mjs', ['up']);
  console.log('\n== Waiting for everything');
  await waitFor('Grafana', `http://127.0.0.1:${env.GRAFANA_PORT}/api/health`);
  await waitFor('telemetry generator', `http://127.0.0.1:${env.SIM_PORT}/health`);
  console.log(`
The lab services are ready.
  Lab UI:   npm run dev, then open http://localhost:5173
  Grafana:  http://localhost:${env.GRAFANA_PORT}
  Stop:     npm run lab:down`);
}

switch (cmd) {
  case 'up':
    dockerRunning();
    await up();
    break;
  case 'fresh':
    dockerRunning();
    console.log('Deleting all stored telemetry and Grafana state, then starting a clean lab...');
    // --remove-orphans also clears containers of services that no longer exist.
    if (compose(['down', '-v', '--remove-orphans']) !== 0) fail('Could not stop the lab services.');
    await up();
    break;
  case 'down':
    dockerRunning();
    process.exit(compose(['down']));
    break;
  default:
    console.error('usage: lab.mjs <up|fresh|down>');
    process.exit(2);
}
