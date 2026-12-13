import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { hasBackends, signUp, startApp } from './harness.js';

describe.skipIf(!hasBackends)(
  'a pull request whose head branch is deleted',
  () => {
    let app: INestApplication;
    let origin: string;
    let user: { cookie: string; key: string };
    let work: string;
    let repo: string;
    let repositoryId: string;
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
      ({ slug: repo, id: repositoryId } = (
        await api()
          .post('/api/repositories')
          .set('cookie', user.cookie)
          .send({ name: 'headless', visibility: 'public' })
          .expect(201)
      ).body);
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

    const read = () =>
      api().get(`${pulls()}/${number}`).set('cookie', user.cookie).expect(200);
    const listed = async (state: string) =>
      (
        await api()
          .get(pulls())
          .query({ state })
          .set('cookie', user.cookie)
          .expect(200)
      ).body.pullRequests.map((pull: { number: number }) => pull.number);

    it('closes, and still opens at its last known head', async () => {
      // the push that deleted the branch closes the request once it is recorded
      for (let attempt = 0; attempt < 50; attempt++) {
        if ((await read()).body.state === 'closed') break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect((await read()).body).toMatchObject({
        number,
        state: 'closed',
        headSha: git('rev-parse', 'feature'),
      });
    });

    it('leaves the open pull requests for the closed ones', async () => {
      expect(await listed('open')).not.toContain(number);
      expect(await listed('closed')).toContain(number);
    });

    it('still opens one left open without its head, with nothing to merge', async () => {
      // as requests whose head was deleted before deleting one closed them were left
      const db = app.get<Database>(DATABASE);
      const [{ issueId }] = await db
        .update(schema.pullRequest)
        .set({ state: 'open', closedBaseSha: null })
        .where(eq(schema.pullRequest.baseRepositoryId, repositoryId))
        .returning({ issueId: schema.pullRequest.issueId });
      await db
        .update(schema.issue)
        .set({ state: 'open', closedAt: null, closedById: null })
        .where(eq(schema.issue.id, issueId));

      expect((await read()).body).toMatchObject({
        number,
        state: 'open',
        mergeable: false,
        changedFiles: 0,
        headSha: git('rev-parse', 'feature'),
      });
    });
  },
);
