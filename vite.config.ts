import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Health checks for the start page (src/game/services.ts): health endpoints only, on the default ports of
    // server/.env.example.
    proxy: {
      '/status/grafana': { target: 'http://127.0.0.1:3000', rewrite: () => '/api/health' },
      '/status/telemetry': { target: 'http://127.0.0.1:4400', rewrite: () => '/health' },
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
});
