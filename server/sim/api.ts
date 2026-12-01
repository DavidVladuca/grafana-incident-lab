// Control API. Reachable from the host (and the lab) only; nothing here is reachable from Grafana.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { PRESET_NAMES, presetScenario, validateScenario, validateState } from '../../src/sim/contract.ts';
import type { Runner } from './runner.ts';

const ALLOWED_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (d) => {
      raw += d;
      if (raw.length > 1_000_000) reject(new Error('body too large'));
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('body is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

export function createApi(runner: Runner): Server {
  return createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('access-control-allow-methods', 'GET, PUT, POST, OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && path === '/health') {
        const ok = runner.loopRunning();
        // `writing`: how far a history being written has got (0 to 1), for the game's progress bar.
        return send(res, ok ? 200 : 503, { status: ok ? 'ok' : 'stopped', runId: runner.engine?.runId ?? null, writing: runner.writingProgress() });
      }
      if (req.method === 'GET' && path === '/state') {
        if (!runner.engine) return send(res, 404, { error: 'no run is active; POST /run first' });
        return send(res, 200, { ...runner.engine.status(), running: runner.loopRunning(), exporter: runner.exporter.stats });
      }
      if (req.method === 'POST' && path === '/run') {
        const body = (await readBody(req)) as Record<string, unknown>;
        const result = await runner.start(body);
        return send(res, result.ok ? 200 : 400, result.ok ? result.value : { errors: result.errors });
      }
      if (req.method === 'POST' && path === '/stop') {
        runner.stop();
        return send(res, 200, { status: 'stopped' });
      }
      if (req.method === 'PUT' && path === '/state') {
        if (!runner.engine) return send(res, 409, { error: 'no run is active; POST /run first' });
        const v = validateState(await readBody(req));
        if (!v.ok) return send(res, 400, { errors: v.errors });
        const transitions = runner.engine.applyState(v.value, runner.nowMs());
        return send(res, 200, { runId: runner.engine.runId, transitions });
      }
      if (req.method === 'PUT' && path === '/scenario') {
        if (!runner.engine) return send(res, 409, { error: 'no run is active; POST /run first' });
        const v = validateScenario(await readBody(req));
        if (!v.ok) return send(res, 400, { errors: v.errors });
        runner.engine.applyScenario(v.value);
        return send(res, 200, { scenario: v.value });
      }
      const preset = path.match(/^\/scenario\/preset\/([^/]+)$/);
      if (req.method === 'POST' && preset) {
        if (!runner.engine) return send(res, 409, { error: 'no run is active; POST /run first' });
        const s = presetScenario(decodeURIComponent(preset[1]!));
        if (!s) return send(res, 404, { error: `unknown preset; choose one of ${PRESET_NAMES.join(', ')}` });
        runner.engine.applyScenario(s);
        return send(res, 200, { scenario: s });
      }
      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 400, { error: (e as Error).message });
    }
  });
}
