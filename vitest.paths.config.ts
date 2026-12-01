import { defineConfig } from 'vitest/config';

// The all-paths test (npm run test:paths): slow, so apart from the everyday tests.
export default defineConfig({
  test: {
    include: ['test/lab/**/*.paths.ts'],
    environment: 'node',
    testTimeout: 600_000,
  },
});
