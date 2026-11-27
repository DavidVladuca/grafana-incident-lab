import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // Ports of the local services, from server/.env when it sets them. Restart the dev server after changing them.
  const env = loadEnv(mode, resolve(__dirname, 'server'), ['GRAFANA_PORT', 'SIM_PORT']);
  const grafanaPort = env.GRAFANA_PORT || '3000';
  const simPort = env.SIM_PORT || '4400';

  return {
    plugins: [react()],
    define: {
      // The Open Grafana button (src/game/services.ts).
      __GRAFANA_URL__: JSON.stringify(`http://localhost:${grafanaPort}`),
    },
    server: {
      port: 5173,
      // Health checks for the start page (src/game/services.ts): health endpoints only.
      proxy: {
        '/status/grafana': { target: `http://127.0.0.1:${grafanaPort}`, rewrite: () => '/api/health' },
        '/status/telemetry': { target: `http://127.0.0.1:${simPort}`, rewrite: () => '/health' },
      },
    },
    build: {
      rollupOptions: {
        // Two entries: the lab (index.html) and the fake shop (shop.html, loaded in an iframe).
        input: {
          lab: resolve(__dirname, 'index.html'),
          shop: resolve(__dirname, 'shop.html'),
        },
      },
    },
  };
});
