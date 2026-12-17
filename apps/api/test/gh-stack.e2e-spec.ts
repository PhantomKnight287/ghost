import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GH_E2E_HOST, realDataHome, runGh, tlsFiles } from './gh.js';
import { apiKey, hasBackends, signUp, startApp } from './harness.js';

/** The `gh stack` extension is installed with `gh extension install github/gh-stack`; without it the suite is skipped, unless GH_STACK_REQUIRED is set, as in CI. */
const hasGhStack = (() => {
  try {
    return execFileSync('gh', ['extension', 'list'], {
      encoding: 'utf8',
      env: { ...process.env, XDG_DATA_HOME: realDataHome },
      stdio: ['ignore', 'pipe', 'ignore'],
    }).includes('gh-stack');
  } catch {
    return false;
  }
})();

type Stack = {
  number: number;
  open: boolean;
  pull_requests: Array<{ number: number; state: string }>;
};

if (process.env.GH_STACK_REQUIRED && !hasGhStack)
  throw new Error(
    'GH_STACK_REQUIRED is set but the gh stack extension is not installed',
  );

describe.skipIf(!hasBackends || !GH_E2E_HOST || !hasGhStack)('gh stack', () => {
  let app: INestApplication;
  let configDir: string;
  let work: string;
  let token: string;
  const username = `ghstack${Date.now()}`;
  const repo = `${username}/tools`;

  const gh = (args: string[]) =>
    runGh(args, {
      configDir,
      token,
      cwd: work,
      dataHome: realDataHome,
    });
  const ok = async (args: string[]) => {
    const result = await gh(args);
    expect(result, result.stderr).toMatchObject({ code: 0 });
    return result.stdout;
  };
  const git = (...args: string[]) =>
    promisify(execFile)(
      'git',
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
      {
        cwd: work,
        env: { ...process.env, GIT_SSL_CAINFO: tlsFiles().certPath },
      },
    );
  const stacks = async () =>
    JSON.parse(await ok(['api', `repos/${repo}/stacks`])) as Stack[];
  const pull = async (number: number) =>
    JSON.parse(await ok(['api', `repos/${repo}/pulls/${number}`])) as {
      state: string;
      merged: boolean;
      base: { ref: string };
    };

  beforeAll(async () => {
    const { key, cert } = tlsFiles();
    ({ app } = await startApp(
      {
        BETTER_AUTH_URL: `https://${GH_E2E_HOST}`,
        WEB_APP_URL: `https://web.${GH_E2E_HOST}`,
      },
      443,
      { key, cert },
    ));
    const owner = await signUp(app, username);
    token = await apiKey(app, owner.userId);
    configDir = mkdtempSync(path.join(tmpdir(), 'gh-stack-e2e-'));
    work = mkdtempSync(path.join(tmpdir(), 'gh-stack-e2e-work-'));
    await request
      .agent(app.getHttpServer())
      .ca(cert)
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: 'tools', visibility: 'public' })
      .expect(201);
    const remote = `https://${username}:${owner.key}@${GH_E2E_HOST}/${repo}.git`;
    await git('init', '-q', '-b', 'main');
    writeFileSync(path.join(work, 'README.md'), '# Tools\n');
    await git('add', '.');
    await git('commit', '-qm', 'readme');
    await git('remote', 'add', 'origin', remote);
    await git('push', '-q', 'origin', 'main');
    // Three branches, each on top of the one before.
    for (const branch of ['layer-1', 'layer-2', 'layer-3']) {
      await git('checkout', '-q', '-b', branch);
      writeFileSync(path.join(work, `${branch}.txt`), `${branch}\n`);
      await git('add', '.');
      await git('commit', '-qm', `Add ${branch}`);
    }
  });

  afterAll(async () => {
    await app?.close();
    if (configDir) rmSync(configDir, { recursive: true, force: true });
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('submits three branches as three requests and one stack', async () => {
    await ok(['stack', 'init', 'layer-1', 'layer-2', 'layer-3']);
    await ok(['stack', 'submit', '--auto', '--open']);
    const open = await stacks();
    expect(open).toHaveLength(1);
    expect(open[0].pull_requests.map((entry) => entry.number)).toEqual([
      1, 2, 3,
    ]);
  });

  it('views the stack', async () => {
    const out = await ok(['stack', 'view', '--short']);
    for (const branch of ['layer-1', 'layer-2', 'layer-3'])
      expect(out).toContain(branch);
  });

  it('merges up to the second request, leaving the third on main', async () => {
    await ok(['stack', 'merge', '2', '--yes', '--merge']);
    expect(await pull(1)).toMatchObject({ merged: true });
    expect(await pull(2)).toMatchObject({ merged: true });
    expect(await pull(3)).toMatchObject({
      state: 'open',
      base: { ref: 'main' },
    });
  });

  it('unstacks what is left', async () => {
    await ok(['stack', 'unstack']);
    const open = (await stacks()).filter((stack) => stack.open);
    expect(open).toEqual([]);
  });
});
