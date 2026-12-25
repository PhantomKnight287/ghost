import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths()],
  ssr: { resolve: { conditions: ['module-sync', 'node'] } },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // As in the unit config: a personal config that signs commits and tags would fail or stall them.
    env: { GIT_CONFIG_GLOBAL: '/dev/null' },
  },
});
