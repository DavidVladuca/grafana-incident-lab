// Polls readiness endpoints until all services defined in compose are ready, or times out.
import { spawnSync } from 'node:child_process';
import { ensureEnv, envFile, composeFile, endpoints } from './lib.mjs';

ensureEnv();
const timeoutSec = Number(process.env.WAIT_TIMEOUT ?? 120);
const all = endpoints();

const r = spawnSync('docker', ['compose', '--env-file', envFile, '-f', composeFile, '--profile', 'observability', 'config', '--services'], { encoding: 'utf8' });
const defined = r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : Object.keys(all);
const targets = Object.entries(all).filter(([name]) => defined.includes(name));

const pending = new Map(targets);
const deadline = Date.now() + timeoutSec * 1000;
let lastNote = '';
while (pending.size && Date.now() < deadline) {
  for (const [name, url] of [...pending]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (res.ok) { pending.delete(name); console.log(`ready: ${name}`); }
    } catch { /* not up yet */ }
  }
  if (pending.size) {
    const note = `waiting for: ${[...pending.keys()].join(', ')}`;
    if (note !== lastNote) console.log(note);
    lastNote = note;
    await new Promise((res) => setTimeout(res, 2000));
  }
}
if (pending.size) {
  console.error(`\nTimed out after ${timeoutSec}s waiting for: ${[...pending.keys()].join(', ')}`);
  console.error('Check "npm run obs:logs". If containers are being killed, raise Docker Desktop memory to at least 6 GB.');
  process.exit(1);
}
console.log('All services ready.');
