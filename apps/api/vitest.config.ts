import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones added by `nest g library`.
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    include: ['**/*.spec.ts', '**/*.spec.tsx'],
    globalSetup: ['./test/unit-setup.ts'],
    setupFiles: ['./test/use-worker-backends.ts'],
    // Each worker has a Redis database, of which there are 16, and holds connections to Postgres, which takes 100.
    maxWorkers: Math.min(availableParallelism(), 8),
    // Specs run real git, and a personal config that signs commits and tags would fail or stall them.
    env: { GIT_CONFIG_GLOBAL: '/dev/null' },
  },
});
