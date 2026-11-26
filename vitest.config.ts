import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts so tests never load the React plugin.
export default defineConfig({
  test: {
    include: ['test/lab/**/*.test.ts', 'test/backend/**/*.test.ts', 'server/sim/test/**/*.test.ts', 'server/controller/test/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 180_000,
  },
});
