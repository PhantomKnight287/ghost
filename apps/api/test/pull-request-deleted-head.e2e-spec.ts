import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasBackends, signUp, startApp } from './harness.js';

describe.skipIf(!hasBackends)(
  'an open pull request whose head branch is deleted',
  () => {
    let app: INestApplication;
    let origin: string;
    let user: { cookie: string; key: string };
    let work: string;
    let repo: string;
    let number: number;
    const owner = `headless${Date.now()}`;

    const api = () => request(app.getHttpServer());
    const pulls = () => `/api/repositories/${owner}/${repo}/pulls`;
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
        { cwd: work, encoding: 'utf8' },
      ).trim();
    // The server runs in this process, so anything that talks to it must not block the event loop.
    const push = (...refs: string[]) =>
      promisify(execFile)(
        'git',
        [
          'push',
          '-q',
          `${origin.replace('://', `://${owner}:${user.key}@`)}/${owner}/${repo}.git`,
          ...refs,
        ],
        { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      );

    beforeAll(async () => {
      ({ app, origin } = await startApp());
      user = await signUp(app, owner);
      repo = (
        await api()
          .post('/api/repositories')
          .set('cookie', user.cookie)
          .send({ name: 'headless', visibility: 'public' })
          .expect(201)
      ).body.slug;
      work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-headless-'));
      git('init', '-q', '-b', 'main');
      git('commit', '-q', '--allow-empty', '-m', 'first');
      git('checkout', '-q', '-b', 'feature');
      git('commit', '-q', '--allow-empty', '-m', 'feature');
      await push('main', 'feature');
      number = (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: 'Feature', base: 'main', head: 'feature' })
          .expect(201)
      ).body.number;
      await push(':feature');
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      if (work) rmSync(work, { recursive: true, force: true });
    });

    it('still opens, at its last known head, with nothing to merge', async () => {
      const pull = await api()
        .get(`${pulls()}/${number}`)
        .set('cookie', user.cookie)
        .expect(200);
      expect(pull.body).toMatchObject({
        number,
        state: 'open',
        mergeable: false,
        changedFiles: 0,
        headSha: git('rev-parse', 'feature'),
      });
    });

    it('stays in the list of open pull requests', async () => {
      const list = await api()
        .get(pulls())
        .query({ state: 'open' })
        .set('cookie', user.cookie)
        .expect(200);
      expect(
        list.body.pullRequests.map((pull: { number: number }) => pull.number),
      ).toContain(number);
    });
  },
);
