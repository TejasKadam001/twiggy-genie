import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: 'tests/setup.ts',
    environment: 'node',
    env: { WEATHER: 'off', LLM_PROVIDER: '' },
    hookTimeout: 60_000,
    testTimeout: 20_000,
    maxWorkers: 4,
  },
});
