import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Each file builds its own in-memory Postgres; keep them in separate workers.
    pool: 'forks',
  },
});
