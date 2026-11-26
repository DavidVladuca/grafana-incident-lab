// npm run test:backend:real: the control API contract test (test/backend/contract.test.ts) against the generator AND a running lab-operator.
// Needs real:up (the cluster) and obs:up. Takes a few minutes: the real backend resets its database and warms up first.
// The test starts a run of its own (run id "contract-test") and ends it with POST /stop.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const url = process.env.BACKEND_REAL_URL ?? 'http://127.0.0.1:4410';
try {
  const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok && r.status !== 503) throw new Error(`HTTP ${r.status}`);
} catch (e) {
  console.error(`lab-operator is not reachable at ${url} (${e.message}). Start the cluster first: npm run obs:up, then npm run real:up`);
  process.exit(1);
}
const vitest = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));
const r = spawnSync(process.execPath, [vitest, 'run', 'test/backend'], { stdio: 'inherit', env: { ...process.env, BACKEND_REAL_URL: url } });
process.exit(r.status ?? 1);
