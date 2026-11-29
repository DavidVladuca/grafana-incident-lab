// Serves POST /game/diagnosis from the Vite server (dev and preview), so grading runs outside the browser.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connect, Plugin } from 'vite';
import { createGrader } from './grade.ts';

const MAX_BODY = 1024;

export function gameServer(designFile: string): Plugin {
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return send(405, { error: 'Use POST.' });

    let text = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => {
      if (text.length <= MAX_BODY) text += chunk;
    });
    req.on('end', () => {
      let body: { incidentId?: unknown; diagnosisId?: unknown };
      try {
        if (text.length > MAX_BODY) throw new Error('too large');
        body = JSON.parse(text) ?? {};
      } catch {
        return send(400, { error: 'Invalid request.' });
      }
      const { incidentId, diagnosisId } = body;
      if (typeof incidentId !== 'string' || typeof diagnosisId !== 'string') return send(400, { error: 'Invalid request.' });
      try {
        // Read on every report, so an edit to the design applies without a restart.
        const feedback = createGrader(designFile)(incidentId, diagnosisId);
        return feedback ? send(200, feedback) : send(404, { error: 'Unknown incident or diagnosis.' });
      } catch (error) {
        console.error(error);
        return send(500, { error: 'Grading failed.' });
      }
    });
  };

  const mount = (middlewares: Connect.Server) => middlewares.use('/game/diagnosis', handle);
  return {
    name: 'game-server',
    configureServer: (server) => void mount(server.middlewares),
    configurePreviewServer: (server) => void mount(server.middlewares),
  };
}
