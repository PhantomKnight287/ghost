import { availableParallelism } from 'node:os';
import { defaultExclude, defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  ssr: { resolve: { conditions: ['module-sync', 'node'] } },
  test: {
    globals: true,
    root: './',
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/use-worker-backends.ts'],
    // Each worker has a Redis database, of which there are 16, and holds connections to Postgres, which takes 100.
    maxWorkers: Math.min(availableParallelism(), 8),
    // Many tests push with real git several times, which takes longer than the default five seconds on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['**/*.e2e-spec.ts'],
          exclude: [...defaultExclude, 'test/gh-*.e2e-spec.ts'],
        },
      },
      // gh takes no port in a host name, so each of these serves on 443 and only one can run at a time.
      {
        extends: true,
        test: {
          name: 'gh',
          include: ['test/gh-*.e2e-spec.ts'],
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
    // As in the unit config: a personal config that signs commits and tags would fail or stall them.
    env: { GIT_CONFIG_GLOBAL: '/dev/null' },
  },
});
