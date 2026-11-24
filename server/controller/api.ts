// HTTP API of the game controller, for the lab UI. Every response is built by Game.view() / Game.report(), which
// whitelist their fields: nothing else (immediate, later, notes, evidence, health, answer keys) can leak through.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Game, GameError } from './game.ts';
import type { SimClient } from './sim-client.ts';
import type { CustomerResponse } from '../../src/sim/api-types.ts';
import type { CustomerViewCache } from './customer.ts';

const ALLOWED_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (d) => {
      raw += d;
      if (raw.length > 100_000) reject(new GameError(413, 'body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        const v = JSON.parse(raw);
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
        resolve(v as Record<string, unknown>);
      } catch {
        reject(new GameError(400, 'body must be a JSON object'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export function createApi(game: Game, sim: SimClient, customer?: CustomerViewCache): Server {
  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && path === '/health') {
        const simOk = await sim.healthy();
        return send(res, simOk ? 200 : 503, { status: simOk ? 'ok' : 'simulator-unreachable' });
      }
      if (req.method === 'GET' && path === '/game') return send(res, 200, game.view());
      if (req.method === 'GET' && path === '/game/customer') {
        const runId = game.runId();
        if (!runId || !customer) return send(res, 200, { running: false } satisfies CustomerResponse);
        try {
          return send(res, 200, { running: true, ...(await customer.get(runId)) } satisfies CustomerResponse);
        } catch (e) {
          throw new GameError(502, (e as Error).message);
        }
      }
      if (req.method === 'POST' && path === '/game/start') {
        const body = await readBody(req);
        const seed = body.seed;
        if (seed !== undefined && typeof seed !== 'number' && typeof seed !== 'string') throw new GameError(400, 'seed must be a number or a string');
        try {
          await game.start(seed);
        } catch (e) {
          throw new GameError(502, (e as Error).message);
        }
        return send(res, 200, game.view());
      }
      if (req.method === 'POST' && path === '/game/diagnosis') {
        const body = await readBody(req);
        const out = game.diagnose(body.diagnosis);
        return send(res, 200, { ...out, game: game.view() });
      }
      if (req.method === 'POST' && path === '/game/action') {
        const body = await readBody(req);
        await game.act(body.choice);
        return send(res, 200, game.view());
      }
      if (req.method === 'GET' && path === '/game/report') return send(res, 200, game.report());
      if (req.method === 'POST' && path === '/game/stop') {
        await game.stop();
        return send(res, 200, game.view());
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof GameError) return send(res, e.status, { error: e.message });
      return send(res, 500, { error: (e as Error).message });
    }
  });
}
