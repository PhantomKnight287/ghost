import { tmpdir } from 'node:os';

import { afterEach, expect, it, vi } from 'vitest';

import { runGit } from './run-git.js';

afterEach(() => vi.unstubAllEnvs());

it('keeps the master keys from git and passes on the rest', async () => {
  vi.stubEnv('SECRETS_MASTER_KEY', 'current');
  vi.stubEnv('SECRETS_MASTER_KEY_PREVIOUS', 'previous');
  vi.stubEnv('GHOST_TEST_KEPT', 'kept');

  const env = await runGit({
    args: ['-c', 'alias.show-env=!env', 'show-env'],
    gitDir: tmpdir(),
  });
  expect(env).toContain('GHOST_TEST_KEPT=kept');
  expect(env).not.toContain('SECRETS_MASTER_KEY');
});
