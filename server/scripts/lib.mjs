// Shared helpers for the obs:* scripts. Zero dependencies.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
export const envFile = join(serverDir, '.env');
export const composeFile = join(serverDir, 'docker-compose.yml');

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/** Create server/.env from .env.example (with a random admin password) if it is missing. */
export function ensureEnv() {
  if (existsSync(envFile)) {
    // Pick up settings added to .env.example after .env was created (never touches existing values).
    const have = parseEnv(readFileSync(envFile, 'utf8'));
    const missing = Object.entries(parseEnv(readFileSync(join(serverDir, '.env.example'), 'utf8'))).filter(([k]) => !(k in have));
    if (missing.length) {
      const text = readFileSync(envFile, 'utf8');
      writeFileSync(envFile, text + (text.endsWith('\n') ? '' : '\n') + missing.map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
      console.log(`Added to server/.env: ${missing.map(([k]) => k).join(', ')}`);
    }
    return;
  }
  const example = readFileSync(join(serverDir, '.env.example'), 'utf8');
  const password = randomBytes(9).toString('base64url');
  writeFileSync(envFile, example.replace(/^GRAFANA_ADMIN_PASSWORD=.*$/m, `GRAFANA_ADMIN_PASSWORD=${password}`));
  console.log(`Created server/.env (Grafana admin password: ${password})`);
}

export function loadEnv() {
  const example = parseEnv(readFileSync(join(serverDir, '.env.example'), 'utf8'));
  const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
  return { ...example, ...local };
}

export function endpoints(env = loadEnv()) {
  const h = '127.0.0.1';
  return {
    grafana: `http://${h}:${env.GRAFANA_PORT}/api/health`,
    prometheus: `http://${h}:${env.PROMETHEUS_PORT}/-/ready`,
    loki: `http://${h}:${env.LOKI_PORT}/ready`,
    tempo: `http://${h}:${env.TEMPO_PORT}/ready`,
    'otel-collector': `http://${h}:${env.COLLECTOR_HEALTH_PORT}/`,
  };
}
