import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { StacksService } from '../src/resources/pull-requests/stacks.service.js';
import { PullRequestPushesService } from '../src/services/pull-requests/pull-request-pushes.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Event = {
  type: string;
  actorUsername: string;
  commitSha: string | null;
  details: unknown;
};

/** What GitHub was seen doing on 2026-12-19 when a push deletes a branch a stack is built on. */
describe.skipIf(!hasBackends)(
  'deleting the base branch of a stack',
  { timeout: 30_000 },
  () => {
    let app: INestApplication;
    let origin: string;
    let user: { cookie: string; key: string };
    let work: string;
    let repo: string;
    let repositoryId: string;
    const owner = `stackbase${Date.now()}`;

    const api = () => request(app.getHttpServer());
    const pulls = () => `/api/repositories/${owner}/${repo}/pulls`;
    const v3 = (path: string) =>
      api()
        .get(`/api/v3/repos/${owner}/${repo}${path}`)
        .set('authorization', `token ${user.key}`)
        .expect(200);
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
    /** `name` off `from`, with one file of its own, pushed. */
    const branch = async (name: string, from: string) => {
      git('checkout', '-q', '-B', name, from);
      writeFileSync(path.join(work, `${name}.txt`), `${name}\n`);
      git('add', `${name}.txt`);
      git('commit', '-q', '-m', name);
      await push(name);
      git('checkout', '-q', 'main');
    };
    const open = async (head: string, base: string) =>
      (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: head, base, head })
          .expect(201)
      ).body.number as number;
    /** `name` off `from` and a request from it into `from`. */
    const stacked = async (name: string, from: string) => {
      await branch(name, from);
      return open(name, from);
    };
    const stack = async (numbers: number[]) =>
      (
        await api()
          .post(`/api/v3/repos/${owner}/${repo}/stacks`)
          .set('authorization', `token ${user.key}`)
          .send({ pull_requests: numbers })
          .expect(201)
      ).body.number as number;
    const pull = async (number: number) =>
      (await v3(`/pulls/${number}`)).body as {
        state: string;
        merged: boolean;
        base: { ref: string };
      };
    const stackBase = async (number: number) =>
      (await v3(`/stacks/${number}`)).body.base.ref as string;
    const changed = async (number: number) =>
      (
        (
          await api()
            .get(`${pulls()}/${number}/files`)
            .set('cookie', user.cookie)
            .expect(200)
        ).body.files as { path: string }[]
      )
        .map((file) => file.path)
        .sort();
    const events = async (number: number) =>
      (
        await api()
          .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
          .expect(200)
      ).body.timeline
        .filter((item: { kind: string }) => item.kind === 'event')
        .map((item: { event: Event }) => item.event) as Event[];
    // A push records what it closed or moved after it lands, so the request is read until it says so.
    const settled = async (
      number: number,
      done: (current: Awaited<ReturnType<typeof pull>>) => boolean,
    ) => {
      for (let attempt = 0; attempt < 50; attempt++) {
        const current = await pull(number);
        if (done(current)) return current;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return pull(number);
    };
    const closed = (number: number) =>
      settled(number, (current) => current.state === 'closed');
    const onBase = (number: number, ref: string) =>
      settled(number, (current) => current.base.ref === ref);

    beforeAll(async () => {
      ({ app, origin } = await startApp());
      user = await signUp(app, owner);
      ({ slug: repo, id: repositoryId } = (
        await api()
          .post('/api/repositories')
          .set('cookie', user.cookie)
          .send({ name: 'stack-base', visibility: 'public' })
          .expect(201)
      ).body);
      work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-stack-base-'));
      git('init', '-q', '-b', 'main');
      writeFileSync(path.join(work, 'readme.txt'), 'first\n');
      git('add', 'readme.txt');
      git('commit', '-q', '-m', 'first');
      await push('main');
      await branch('dev', 'main');
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      if (work) rmSync(work, { recursive: true, force: true });
    });

    it('retargets the bottom of a stack on a deleted plain branch to the default branch, not the branch it was cut from', async () => {
      await branch('rel', 'dev');
      const bottom = await stacked('rel-a', 'rel');
      const top = await stacked('rel-b', 'rel-a');
      const number = await stack([bottom, top]);
      await push(':rel');

      expect(await onBase(bottom, 'main')).toMatchObject({
        state: 'open',
        base: { ref: 'main' },
      });
      expect(await stackBase(number)).toBe('main');
      expect((await pull(top)).base.ref).toBe('rel-a');
      expect((await events(bottom)).slice(-2)).toMatchObject([
        { type: 'base_ref_deleted', actorUsername: owner, commitSha: null },
        {
          type: 'automatic_base_change_succeeded',
          actorUsername: owner,
          details: { from: 'rel', to: 'main' },
        },
      ]);
      // The pull refs were synced again, so the range is read on main.
      expect(await changed(bottom)).toEqual([
        'dev.txt',
        'rel-a.txt',
        'rel.txt',
      ]);
    });

    it('retargets to the default branch when the base was the head of a request merged elsewhere', async () => {
      const trunk = await stacked('merged-t', 'dev');
      const bottom = await stacked('merged-a', 'merged-t');
      const top = await stacked('merged-b', 'merged-a');
      await stack([bottom, top]);
      await api()
        .post(`${pulls()}/${trunk}/merge`)
        .set('cookie', user.cookie)
        .send({ method: 'merge' })
        .expect(201);
      await push(':merged-t');

      expect((await onBase(bottom, 'main')).base.ref).toBe('main');
    });

    it('closes the request the base was the head of, and retargets the stack', async () => {
      const trunk = await stacked('open-t', 'main');
      const bottom = await stacked('open-a', 'open-t');
      const top = await stacked('open-b', 'open-a');
      await stack([bottom, top]);
      await push(':open-t');

      expect((await closed(trunk)).state).toBe('closed');
      expect((await events(trunk)).map((event) => event.type)).toContain(
        'head_ref_deleted',
      );
      expect(await onBase(bottom, 'main')).toMatchObject({ state: 'open' });
    });

    it('closes the request above an unmerged entry whose head is deleted, as GitHub does', async () => {
      const bottom = await stacked('mid-a', 'main');
      const middle = await stacked('mid-b', 'mid-a');
      const top = await stacked('mid-c', 'mid-b');
      const number = await stack([bottom, middle, top]);
      await push(':mid-b');

      expect((await closed(middle)).state).toBe('closed');
      expect((await closed(top)).state).toBe('closed');
      expect((await events(middle)).map((event) => event.type)).toContain(
        'head_ref_deleted',
      );
      expect((await events(top)).slice(-2).map((event) => event.type)).toEqual([
        'base_ref_deleted',
        'closed',
      ]);
      expect((await pull(bottom)).state).toBe('open');
      expect((await v3(`/stacks/${number}`)).body.pull_requests).toHaveLength(
        3,
      );
    });

    it('retargets the open entry left on the base once the bottom merged', async () => {
      await branch('done-rel', 'main');
      const bottom = await stacked('done-a', 'done-rel');
      const top = await stacked('done-b', 'done-a');
      const number = await stack([bottom, top]);
      git('checkout', '-q', 'done-rel');
      git('merge', '-q', '--no-ff', '-m', 'merge done-a', 'done-a');
      await push('done-rel');
      git('checkout', '-q', 'main');
      expect((await onBase(top, 'done-rel')).base.ref).toBe('done-rel');
      await push(':done-rel');

      expect(await onBase(top, 'main')).toMatchObject({
        state: 'open',
        base: { ref: 'main' },
      });
      expect((await pull(bottom)).merged).toBe(true);
      expect(await stackBase(number)).toBe('main');
    });

    it('closes a bottom whose head is the default branch', async () => {
      await branch('head-rel', 'dev');
      const bottom = await open('main', 'head-rel');
      const top = await stacked('head-n', 'main');
      const number = await stack([bottom, top]);
      await push(':head-rel');

      expect((await closed(bottom)).state).toBe('closed');
      expect(
        (await events(bottom)).slice(-2).map((event) => event.type),
      ).toEqual(['base_ref_deleted', 'closed']);
      expect(await stackBase(number)).toBe('head-rel');
    });

    it('closes a bottom whose head already has an open request into the default branch', async () => {
      await branch('dup-rel', 'main');
      await branch('dup-a', 'dup-rel');
      await open('dup-a', 'main');
      const bottom = await open('dup-a', 'dup-rel');
      const top = await stacked('dup-b', 'dup-a');
      await stack([bottom, top]);
      await push(':dup-rel');

      expect((await closed(bottom)).state).toBe('closed');
      expect((await events(bottom)).map((event) => event.type)).toContain(
        'base_ref_deleted',
      );
    });

    it('leaves a request opened after the push alone', async () => {
      await branch('late-rel', 'main');
      const bottom = await stacked('late-a', 'late-rel');
      const top = await stacked('late-b', 'late-a');
      const number = await stack([bottom, top]);
      // As if it were opened on a branch restored after the deleting push was received.
      const db = app.get<Database>(DATABASE);
      await db
        .update(schema.issue)
        .set({ createdAt: sql`now() + interval '1 hour'` })
        .where(
          and(
            eq(schema.issue.repositoryId, repositoryId),
            eq(schema.issue.number, bottom),
          ),
        );
      await push(':late-rel');
      // Another request on the same push's path settles first, so this one has been passed over by then.
      const witness = await stacked('late-w', 'late-b');
      await push(':late-b');
      await closed(witness);

      expect(await pull(bottom)).toMatchObject({
        state: 'open',
        base: { ref: 'late-rel' },
      });
      expect(await stackBase(number)).toBe('late-rel');
    });

    it('still closes the requests on a deleted base when retargeting its stacks fails', async () => {
      await branch('fail-rel', 'main');
      const bottom = await stacked('fail-a', 'fail-rel');
      await stacked('fail-b', 'fail-a').then((top) => stack([bottom, top]));
      const loose = await stacked('fail-x', 'fail-rel');
      const spy = vi
        .spyOn(
          app.get(PullRequestPushesService) as unknown as {
            retargetStacks: () => Promise<void>;
          },
          'retargetStacks',
        )
        .mockRejectedValueOnce(
          new Error('the default branch could not be read'),
        );
      await push(':fail-rel');

      expect((await closed(loose)).state).toBe('closed');
      expect((await closed(bottom)).state).toBe('closed');
      spy.mockRestore();
    });

    it('closes a bottom whose stack has the default branch as a head above it', async () => {
      await branch('upper-rel', 'main');
      const bottom = await stacked('upper-a', 'upper-rel');
      const top = await open('main', 'upper-a');
      const number = await stack([bottom, top]);
      await push(':upper-rel');

      expect((await closed(bottom)).state).toBe('closed');
      expect(await stackBase(number)).toBe('upper-rel');
    });

    it('checks a request added to a stack against the base the stack has once locked', async () => {
      await branch('add-rel', 'main');
      const bottom = await stacked('add-a', 'add-rel');
      const top = await stacked('add-b', 'add-a');
      const number = await stack([bottom, top]);
      const onMain = await open('main', 'add-b');
      const stacks = app.get(StacksService);
      const lock = stacks.lock.bind(stacks);
      const spy = vi
        .spyOn(stacks, 'lock')
        .mockImplementationOnce(async (tx, stackId) => {
          // As a deletion of add-rel commits between the add's read and its lock.
          await app
            .get<Database>(DATABASE)
            .update(schema.pullRequestStack)
            .set({ baseRef: 'main' })
            .where(eq(schema.pullRequestStack.id, stackId));
          return lock(tx, stackId);
        });
      try {
        const { body } = await api()
          .post(`/api/v3/repos/${owner}/${repo}/stacks/${number}/add`)
          .set('authorization', `token ${user.key}`)
          .send({ pull_requests: [onMain] })
          .expect(422);
        expect(body.message).toMatch(/#\d+/);
      } finally {
        spy.mockRestore();
      }
      expect((await v3(`/stacks/${number}`)).body.pull_requests).toHaveLength(
        2,
      );
    });

    it('leaves a stack made after the push alone, as one on a branch restored since', async () => {
      await branch('next-rel', 'main');
      const bottom = await stacked('next-a', 'next-rel');
      const top = await stacked('next-b', 'next-a');
      const number = await stack([bottom, top]);
      await app
        .get<Database>(DATABASE)
        .update(schema.pullRequestStack)
        .set({ createdAt: sql`now() + interval '1 hour'` })
        .where(
          and(
            eq(schema.pullRequestStack.repositoryId, repositoryId),
            eq(schema.pullRequestStack.number, number),
          ),
        );
      await push(':next-rel');

      expect((await closed(bottom)).state).toBe('closed');
      expect(await stackBase(number)).toBe('next-rel');
    });
  },
);
