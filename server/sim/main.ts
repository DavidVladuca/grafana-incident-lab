// telemetry-sim entry point: config, runner (tick loop) and control API.

import { createApi } from './api.ts';
import { Runner } from './runner.ts';

const endpoint = process.env.OTLP_ENDPOINT ?? 'http://127.0.0.1:4318';
const port = Number(process.env.SIM_PORT ?? 4400);
const bind = process.env.SIM_BIND ?? '127.0.0.1';

const runner = new Runner({ endpoint });
const server = createApi(runner);
server.listen(port, bind, () => console.log(`telemetry-sim control API on http://${bind}:${port}, sending OTLP to ${endpoint}`));

if ((process.env.SIM_AUTOSTART ?? '1') !== '0') {
  const seed = process.env.SIM_SEED;
  const started = await runner.start({ ...(seed ? { seed } : {}) });
  if (started.ok) console.log(`run ${started.value.runId} started with ${started.value.backfillMinutes} minutes of backfill`);
  else console.error('could not start the default run:', started.errors);
}

const shutdown = () => {
  runner.stop();
  server.close();
  setTimeout(() => process.exit(0), 200).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
