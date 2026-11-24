// game-controller entry point: config, game and HTTP API. One game at a time.

import { readFileSync } from 'node:fs';
import type { DesignTree } from '../../src/sim/tree.ts';
import { createApi } from './api.ts';
import { CustomerViewCache, httpPromQuery } from './customer.ts';
import { loadConfig } from './config.ts';
import { Game } from './game.ts';
import { HttpSimClient } from './sim-client.ts';

const config = loadConfig();
const tree = JSON.parse(readFileSync(config.treePath, 'utf8')) as DesignTree;
const sim = new HttpSimClient(config.simUrl);
const game = new Game({ tree, sim, timing: config.timing });
const server = createApi(game, sim, new CustomerViewCache(httpPromQuery(config.prometheusUrl)));

server.listen(config.port, config.bind, () => {
  console.log(`game-controller on http://${config.bind}:${config.port}, simulator at ${config.simUrl}, time scale ${config.timeScale}`);
});

const shutdown = () => {
  server.close();
  setTimeout(() => process.exit(0), 200).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
