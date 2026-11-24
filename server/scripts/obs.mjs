// Wrapper around docker compose for the observability stack: node server/scripts/obs.mjs <up|down|reset|logs>
import { spawnSync } from 'node:child_process';
import { ensureEnv, envFile, composeFile } from './lib.mjs';

const cmd = process.argv[2];
ensureEnv();
const base = ['compose', '--env-file', envFile, '-f', composeFile, '--profile', 'observability'];

function docker(args) {
  const r = spawnSync('docker', [...base, ...args], { stdio: 'inherit' });
  if (r.error) {
    console.error(`Could not run docker: ${r.error.message}. Is Docker Desktop installed and running?`);
    process.exit(1);
  }
  return r.status ?? 1;
}

switch (cmd) {
  case 'up': {
    const s = docker(['up', '-d']);
    if (s !== 0) process.exit(s);
    const w = spawnSync(process.execPath, [new URL('./wait-ready.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], { stdio: 'inherit' });
    if (w.status !== 0) process.exit(w.status ?? 1);
    // Restrict the Internal folder to Admin (cannot be provisioned from files).
    const init = spawnSync(process.execPath, [new URL('./grafana-init.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')], { stdio: 'inherit' });
    process.exit(init.status ?? 1);
    break;
  }
  case 'down':
    process.exit(docker(['down']));
  case 'reset':
    process.exit(docker(['down', '-v']));
  case 'logs':
    process.exit(docker(['logs', '-f', '--tail', '50']));
  default:
    console.error('usage: obs.mjs <up|down|reset|logs>');
    process.exit(2);
}
