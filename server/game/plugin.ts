// Serves the game from the Vite server (dev and preview), so grading and control of the simulation run outside the
// browser. Under /game:
//   GET  /            the game in progress
//   POST /start       start a new game
//   POST /diagnosis   { incidentId, diagnosisId } report a problem
//   POST /action      { optionId } apply a repair
//   POST /close       close the incident
//   POST /skip        skip ahead past the repair, and close the incident
//   POST /continue    go on to the next incident
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import { createGame, GameError, type GameEngine } from './engine.ts';
import { loki, prometheus } from './metrics.ts';
import { httpSimulator } from './simulator.ts';
import { fileStore } from './store.ts';

const MAX_BODY = 1024;

type Body = Record<string, unknown>;

function text(body: Body, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') throw new GameError(400, 'Invalid request.');
  return value;
}

export function gameHandler(game: GameEngine) {
  const routes: Record<string, { method: 'GET' | 'POST'; run: (body: Body) => unknown }> = {
    '/': { method: 'GET', run: () => game.view() },
    '/start': { method: 'POST', run: () => game.start() },
    '/diagnosis': { method: 'POST', run: (body) => game.report(text(body, 'incidentId'), text(body, 'diagnosisId')) },
    '/action': { method: 'POST', run: (body) => game.act(text(body, 'optionId')) },
    '/close': { method: 'POST', run: () => game.close() },
    '/skip': { method: 'POST', run: () => game.skip() },
    '/continue': { method: 'POST', run: () => game.proceed() },
  };

  return (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (!Object.hasOwn(routes, path)) return send(404, { error: 'Not found.' });
    const route = routes[path];
    if (req.method !== route.method) return send(405, { error: `Use ${route.method}.` });
    // Another website cannot send this content type here without being allowed to, so it cannot play the game.
    if (route.method === 'POST' && !req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Send JSON.' });

    let received = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      if (received.length <= MAX_BODY) received += chunk;
    });
    req.on('end', async () => {
      let body: Body;
      try {
        if (received.length > MAX_BODY) throw new Error('too large');
        body = (received ? JSON.parse(received) : null) ?? {};
      } catch {
        return send(400, { error: 'Invalid request.' });
      }
      try {
        send(200, await route.run(body));
      } catch (error) {
        if (error instanceof GameError) return send(error.status, { error: error.message });
        console.error(error);
        send(500, { error: 'The game server failed.' });
      }
    });
  };
}

export interface GameServerOptions {
  /** The design JSON. It is read as the game goes on, so an edit applies without a restart. */
  designFile: string;
  /** Where the game in progress is saved. */
  saveFile: string;
  /** The generator's control API. */
  simulatorUrl: string;
  /** Prometheus, which an incident is judged from. */
  metricsUrl: string;
  /** Loki, which holds the Kubernetes events that show a change taking effect. */
  logsUrl: string;
}

export function gameServer({ designFile, saveFile, simulatorUrl, metricsUrl, logsUrl }: GameServerOptions): Plugin {
  const mount = (middlewares: Connect.Server) => {
    const game = createGame({ designFile, simulator: httpSimulator(simulatorUrl), metrics: prometheus(metricsUrl), events: loki(logsUrl), store: fileStore(saveFile) });
    middlewares.use('/game', gameHandler(game));
  };
  return {
    name: 'game-server',
    configureServer: (server) => void mount(server.middlewares),
    configurePreviewServer: (server) => void mount(server.middlewares),
  };
}
