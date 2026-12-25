import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { PullRequestRangesService } from '../src/services/pull-requests/pull-request-ranges.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Pull = { state: string; mergeCommitSha: string | null };

describe.skipIf(!hasBackends)('pull requests merged by a push', () => {
  let app: INestApplication;
  let origin: string;
  let user: { cookie: string; key: string };
  let work: string;
  let repo: string;
  let repositoryId: string;
  const owner = `mergedpush${Date.now()}`;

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
  const commit = (file: string, message: string) => {
    writeFileSync(path.join(work, file), `${message}\n`);
    git('add', file);
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const open = async (head: string) =>
    (
      await api()
        .post(pulls())
        .set('cookie', user.cookie)
        .send({ title: head, base: 'main', head })
        .expect(201)
    ).body.number as number;
  const pull = async (number: number) =>
    (
      await api()
        .get(`${pulls()}/${number}`)
        .set('cookie', user.cookie)
        .expect(200)
    ).body as Pull;
  const changed = async (number: number) =>
    (
      (
        await api()
          .get(`${pulls()}/${number}/files`)
          .set('cookie', user.cookie)
          .expect(200)
      ).body.files as { path: string }[]
    ).map((file) => file.path);
  // A push records what it merged after it lands, so the request is read until it says so.
  const settled = async (number: number, state: string) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const current = await pull(number);
      if (current.state === state) return current;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return pull(number);
  };
  /** A branch off main with one file of its own, pushed. */
  const branch = async (name: string) => {
    git('checkout', '-q', '-B', name, 'main');
    const head = commit(`${name}.txt`, name);
    await push(name);
    git('checkout', '-q', 'main');
    return head;
  };

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    user = await signUp(app, owner);
    ({ slug: repo, id: repositoryId } = (
      await api()
        .post('/api/repositories')
        .set('cookie', user.cookie)
        .send({ name: 'merged-by-push', visibility: 'public' })
        .expect(201)
    ).body);
    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-merged-push-'));
    git('init', '-q', '-b', 'main');
    commit('readme.txt', 'first');
    await push('main');
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('marks a request merged when a merge commit brings its head into the base', async () => {
    await branch('merged');
    const number = await open('merged');
    commit('elsewhere.txt', 'elsewhere');
    git('merge', '-q', '--no-ff', '-m', 'merge merged', 'merged');
    const mergeCommit = git('rev-parse', 'HEAD');
    await push('main');

    expect(await settled(number, 'merged')).toMatchObject({
      state: 'merged',
      mergeCommitSha: mergeCommit,
    });
    expect(await changed(number)).toEqual(['merged.txt']);
    const { body } = await api()
      .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
      .expect(200);
    expect(
      body.timeline.some(
        (item: { kind: string; event?: { type: string; commitSha: string } }) =>
          item.event?.type === 'merged' && item.event.commitSha === mergeCommit,
      ),
    ).toBe(true);
  });

  it('marks a request merged by a fast-forward of the base', async () => {
    const head = await branch('fast');
    const number = await open('fast');
    git('merge', '-q', '--ff-only', 'fast');
    await push('main');

    expect(await settled(number, 'merged')).toMatchObject({
      state: 'merged',
      mergeCommitSha: head,
    });
    expect(await changed(number)).toEqual(['fast.txt']);
  });

  it('marks a request merged by a fast-forward of the base in the push that deletes its head', async () => {
    const head = await branch('fast-gone');
    const number = await open('fast-gone');
    git('merge', '-q', '--ff-only', 'fast-gone');
    await push('main', ':fast-gone');

    expect(await settled(number, 'merged')).toMatchObject({
      state: 'merged',
      mergeCommitSha: head,
    });
    expect(await changed(number)).toEqual(['fast-gone.txt']);
  });

  it('advances the stack when the push merging its bottom request deletes that head, rather than closing the request above on it', async () => {
    await branch('stack-a');
    git('checkout', '-q', '-B', 'stack-b', 'stack-a');
    commit('stack-b.txt', 'stack-b');
    await push('stack-b');
    git('checkout', '-q', 'main');
    const lower = await open('stack-a');
    const upper = (
      await api()
        .post(pulls())
        .set('cookie', user.cookie)
        .send({ title: 'stack-b', base: 'stack-a', head: 'stack-b' })
        .expect(201)
    ).body.number as number;
    await api()
      .post(`/api/v3/repos/${owner}/${repo}/stacks`)
      .set('authorization', `token ${user.key}`)
      .send({ pull_requests: [lower, upper] })
      .expect(201);
    git('merge', '-q', '--ff-only', 'stack-a');
    await push('main', ':stack-a');

    expect((await settled(lower, 'merged')).state).toBe('merged');
    const above = (
      await api()
        .get(`/api/v3/repos/${owner}/${repo}/pulls/${upper}`)
        .set('authorization', `token ${user.key}`)
        .expect(200)
    ).body;
    expect([above.state, above.base.ref]).toEqual(['open', 'main']);
  });

  it('closes a request whose head was deleted though it was retargeted while its close was worked out', async () => {
    const head = await branch('gone-head');
    const number = await open('gone-head');
    const db = app.get<Database>(DATABASE);
    const own = and(
      eq(schema.pullRequest.baseRepositoryId, repositoryId),
      eq(schema.pullRequest.headRef, 'gone-head'),
    );
    const ranges = app.get(PullRequestRangesService);
    const atClose = ranges.atClose.bind(ranges);
    const spy = vi
      .spyOn(ranges, 'atClose')
      .mockImplementationOnce(async (request, tips) => {
        const closing = await atClose(request, tips);
        await db
          .update(schema.pullRequest)
          .set({ baseRef: 'elsewhere' })
          .where(own);
        return (
          closing ?? { state: 'closed', closedBaseSha: head, headSha: head }
        );
      });
    try {
      await push(':gone-head');
      expect((await settled(number, 'closed')).state).toBe('closed');
    } finally {
      spy.mockRestore();
    }
    const [row] = await db
      .select({ closedBaseSha: schema.pullRequest.closedBaseSha })
      .from(schema.pullRequest)
      .where(own);
    expect(row!.closedBaseSha).toBeNull();
  });

  it('records a close that arrives before the merging push is recorded as the merge', async () => {
    await branch('raced');
    const number = await open('raced');
    git('merge', '-q', '--no-ff', '-m', 'merge raced', 'raced');
    const mergeCommit = git('rev-parse', 'HEAD');
    await push('main');
    await settled(number, 'merged');
    // as if Ghost Sync closed the request before the push's merge was recorded
    const db = app.get<Database>(DATABASE);
    const [{ issueId }] = await db
      .update(schema.pullRequest)
      .set({
        state: 'open',
        mergeCommitSha: null,
        closedBaseSha: null,
        mergedAt: null,
      })
      .where(
        and(
          eq(schema.pullRequest.baseRepositoryId, repositoryId),
          eq(schema.pullRequest.headRef, 'raced'),
        ),
      )
      .returning({ issueId: schema.pullRequest.issueId });
    await db
      .update(schema.issue)
      .set({ state: 'open', closedAt: null, closedById: null })
      .where(eq(schema.issue.id, issueId));

    await api()
      .patch(`/api/v3/repos/${owner}/${repo}/pulls/${number}`)
      .set('authorization', `token ${user.key}`)
      .send({ state: 'closed' })
      .expect(200);

    expect(await pull(number)).toMatchObject({
      state: 'merged',
      mergeCommitSha: mergeCommit,
    });
    expect(await changed(number)).toEqual(['raced.txt']);
  });

  describe('closing the issues a merged request names', () => {
    const openIssue = async (title: string) =>
      (
        await api()
          .post(`/api/repositories/${owner}/${repo}/issues`)
          .set('cookie', user.cookie)
          .send({ title })
          .expect(201)
      ).body.number as number;
    const stateOf = async (number: number) =>
      (
        await api()
          .get(`/api/repositories/${owner}/${repo}/issues/${number}`)
          .set('cookie', user.cookie)
          .expect(200)
      ).body.state as string;
    const openNaming = async (head: string, body: string, base = 'main') =>
      (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: head, body, base, head })
          .expect(201)
      ).body.number as number;
    const closes = (issue: number) =>
      vi.waitFor(async () => expect(await stateOf(issue)).toBe('closed'), {
        timeout: 5_000,
        interval: 100,
      });

    it('closes what the description closes, not what it mentions, naming the request', async () => {
      const [fixed, mentioned] = [
        await openIssue('fixed'),
        await openIssue('mentioned'),
      ];
      await branch('closing');
      const number = await openNaming(
        'closing',
        `Closes #${fixed}, see #${mentioned}`,
      );
      git('merge', '-q', '--no-ff', '-m', 'merge it', 'closing');
      await push('main');

      await closes(fixed);
      expect(await stateOf(mentioned)).toBe('open');
      const { body } = await api()
        .get(`/api/repositories/${owner}/${repo}/issues/${fixed}/timeline`)
        .expect(200);
      const closed = body.timeline.find(
        (item: { event?: { type: string } }) => item.event?.type === 'closed',
      );
      expect(JSON.stringify(closed)).toContain(`"sourceNumber":${number}`);
    });

    it('closes them on a fast-forward, in the push that deletes the head too', async () => {
      for (const [name, extra] of [
        ['closing-fast', []],
        ['closing-gone', [':closing-gone']],
      ] as const) {
        const issue = await openIssue(name);
        await branch(name);
        await openNaming(name, `Fixes #${issue}`);
        git('merge', '-q', '--ff-only', name);
        await push('main', ...extra);
        await closes(issue);
      }
    });

    it('closes them when closing the request records the merge', async () => {
      const issue = await openIssue('raced');
      await branch('closing-raced');
      const number = await openNaming('closing-raced', `Closes #${issue}`);
      const ranges = app.get(PullRequestRangesService);
      const head = git('rev-parse', 'closing-raced');
      const spy = vi.spyOn(ranges, 'atClose').mockResolvedValueOnce({
        state: 'merged',
        mergeCommitSha: head,
        closedBaseSha: git('rev-parse', 'main'),
        headSha: head,
      });
      try {
        await api()
          .post(`/api/repositories/${owner}/${repo}/issues/${number}/close`)
          .set('cookie', user.cookie)
          .expect(201);
      } finally {
        spy.mockRestore();
      }
      expect(await stateOf(issue)).toBe('closed');
    });

    it.each([
      ['kept', false],
      ['deleted', true],
    ])(
      'merges every request of a stack one push lands, its heads %s, closing what each names',
      async (label, deleteHeads) => {
        const heads = ['a', 'b', 'c'].map((part) => `whole-${label}-${part}`);
        const issues: number[] = [];
        const numbers: number[] = [];
        let below = 'main';
        for (const head of heads) {
          git('checkout', '-q', '-B', head, below);
          commit(`${head}.txt`, head);
          await push(head);
          issues.push(await openIssue(head));
          numbers.push(
            await openNaming(head, `Closes #${issues.at(-1)}`, below),
          );
          below = head;
        }
        await api()
          .post(`/api/v3/repos/${owner}/${repo}/stacks`)
          .set('authorization', `token ${user.key}`)
          .send({ pull_requests: numbers })
          .expect(201);
        git('checkout', '-q', 'main');
        git('merge', '-q', '--no-ff', '-m', 'merge the stack', below);
        const mergeCommitSha = git('rev-parse', 'HEAD');
        await push(
          'main',
          ...(deleteHeads ? heads.map((head) => `:${head}`) : []),
        );

        for (const [index, number] of numbers.entries()) {
          expect(await settled(number, 'merged')).toMatchObject({
            state: 'merged',
            mergeCommitSha,
          });
          expect(await changed(number)).toEqual([`${heads[index]}.txt`]);
          await closes(issues[index]!);
          const { body } = await api()
            .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
            .set('cookie', user.cookie)
            .expect(200);
          expect(
            body.timeline.some(
              (item: { event?: { type: string } }) =>
                item.event?.type === 'head_ref_deleted',
            ),
          ).toBe(deleteHeads);
        }
      },
      30_000,
    );

    it('leaves the rest of a stack open when a push lands only part of it', async () => {
      const heads = ['part-a', 'part-b', 'part-c'];
      const numbers: number[] = [];
      let below = 'main';
      for (const head of heads) {
        git('checkout', '-q', '-B', head, below);
        commit(`${head}.txt`, head);
        await push(head);
        numbers.push(await openNaming(head, '', below));
        below = head;
      }
      await api()
        .post(`/api/v3/repos/${owner}/${repo}/stacks`)
        .set('authorization', `token ${user.key}`)
        .send({ pull_requests: numbers })
        .expect(201);
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '-m', 'merge two', 'part-b');
      await push('main');

      expect((await settled(numbers[1]!, 'merged')).state).toBe('merged');
      expect((await pull(numbers[0]!)).state).toBe('merged');
      await new Promise((resolve) => setTimeout(resolve, 500));
      const { body: top } = await api()
        .get(`/api/v3/repos/${owner}/${repo}/pulls/${numbers[2]}`)
        .set('authorization', `token ${user.key}`)
        .expect(200);
      expect([top.state, top.base.ref]).toEqual(['open', 'main']);
    }, 30_000);

    it('closes nothing for a merge into another branch or a request closed unmerged', async () => {
      const issue = await openIssue('kept');
      git('checkout', '-q', '-B', 'closing-base', 'main');
      await push('closing-base');
      git('checkout', '-q', 'main');
      await branch('closing-elsewhere');
      const elsewhere = await openNaming(
        'closing-elsewhere',
        `Closes #${issue}`,
        'closing-base',
      );
      git('checkout', '-q', 'closing-base');
      git('merge', '-q', '--no-ff', '-m', 'merge it', 'closing-elsewhere');
      await push('closing-base');
      git('checkout', '-q', 'main');
      expect((await settled(elsewhere, 'merged')).state).toBe('merged');

      await branch('closing-dropped');
      const dropped = await openNaming('closing-dropped', `Closes #${issue}`);
      await api()
        .post(`/api/repositories/${owner}/${repo}/issues/${dropped}/close`)
        .set('cookie', user.cookie)
        .expect(201);

      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(await stateOf(issue)).toBe('open');
    });
  });

  it('leaves a request open while the base has not taken its head', async () => {
    await branch('waiting');
    const number = await open('waiting');
    commit('unrelated.txt', 'unrelated');
    await push('main');

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await pull(number)).state).toBe('open');
    expect(await changed(number)).toEqual(['waiting.txt']);
  });

  it('keeps the diff a closed request closed with once its head lands in the base', async () => {
    await branch('closed');
    const number = await open('closed');
    await api()
      .post(`/api/repositories/${owner}/${repo}/issues/${number}/close`)
      .set('cookie', user.cookie)
      .expect(201);
    git('merge', '-q', '--no-ff', '-m', 'merge closed', 'closed');
    await push('main');

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await pull(number)).state).toBe('closed');
    expect(await changed(number)).toEqual(['closed.txt']);
  });

  it('follows the branches again once reopened', async () => {
    await branch('reopened');
    const number = await open('reopened');
    await api()
      .post(`/api/repositories/${owner}/${repo}/issues/${number}/close`)
      .set('cookie', user.cookie)
      .expect(201);
    git('checkout', '-q', 'reopened');
    commit('reopened-more.txt', 'more');
    await push('reopened');
    git('checkout', '-q', 'main');
    expect(await changed(number)).toEqual(['reopened.txt']);

    await api()
      .patch(`/api/v3/repos/${owner}/${repo}/pulls/${number}`)
      .set('authorization', `token ${user.key}`)
      .send({ state: 'open' })
      .expect(200);
    expect((await changed(number)).sort()).toEqual([
      'reopened-more.txt',
      'reopened.txt',
    ]);
  });

  describe('repairing a request closed before its range was kept', () => {
    const repair = (id: string, apply: boolean) =>
      app.get(PullRequestRangesService).repairClosed(id, { apply });
    /** Opens and closes a request on `name`, then forgets the range it closed on, as a request closed before Ghost kept one. */
    const closedLongAgo = async (name: string) => {
      const head = await branch(name);
      const number = await open(name);
      await api()
        .post(`/api/repositories/${owner}/${repo}/issues/${number}/close`)
        .set('cookie', user.cookie)
        .expect(201);
      const db = app.get<Database>(DATABASE);
      const [{ id }] = await db
        .select({ id: schema.pullRequest.id })
        .from(schema.pullRequest)
        .innerJoin(
          schema.issue,
          eq(schema.issue.id, schema.pullRequest.issueId),
        )
        .where(
          and(
            eq(schema.issue.number, number),
            eq(schema.issue.repositoryId, repositoryId),
          ),
        );
      await db
        .update(schema.pullRequest)
        .set({ closedBaseSha: null })
        .where(eq(schema.pullRequest.id, id));
      return { id, number, head };
    };

    it('makes a request merged by the merge commit that took its head', async () => {
      const { id, number } = await closedLongAgo('legacy-merged');
      git('merge', '-q', '--no-ff', '-m', 'merge legacy', 'legacy-merged');
      const mergeCommit = git('rev-parse', 'HEAD');
      await push('main');
      expect(await changed(number)).toEqual([]);

      expect(await repair(id, false)).toEqual({
        outcome: 'merged',
        mergeCommitSha: mergeCommit,
      });
      expect((await pull(number)).state).toBe('closed');

      await repair(id, true);
      expect(await pull(number)).toMatchObject({
        state: 'merged',
        mergeCommitSha: mergeCommit,
      });
      expect(await changed(number)).toEqual(['legacy-merged.txt']);
      const { body } = await api()
        .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
        .expect(200);
      const events = body.timeline
        .filter((item: { kind: string }) => item.kind === 'event')
        .map((item: { event: { type: string } }) => item.event.type);
      expect(events).toContain('merged');
      expect(events).not.toContain('closed');
      expect(await repair(id, true)).toEqual({ outcome: 'kept' });
    });

    it('pins a request whose head never reached the base', async () => {
      const { id, number, head } = await closedLongAgo('legacy-open');
      const baseTip = git('rev-parse', 'main');

      expect(await repair(id, true)).toEqual({
        outcome: 'pinned',
        closedBaseSha: baseTip,
        head,
      });
      commit('later.txt', 'later');
      await push('main');
      expect(await changed(number)).toEqual(['legacy-open.txt']);
    });

    it('only reports a request its base fast-forwarded to', async () => {
      const { id, number, head } = await closedLongAgo('legacy-fast');
      git('merge', '-q', '--ff-only', 'legacy-fast');
      await push('main');

      expect(await repair(id, true)).toEqual({ outcome: 'fast-forward', head });
      expect((await pull(number)).state).toBe('closed');
    });

    it('reports a request whose base branch is gone', async () => {
      git('checkout', '-q', '-B', 'side', 'main');
      await push('side');
      git('checkout', '-q', '-B', 'legacy-gone', 'side');
      commit('legacy-gone.txt', 'gone');
      await push('legacy-gone');
      git('checkout', '-q', 'main');
      const number = (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: 'gone', base: 'side', head: 'legacy-gone' })
          .expect(201)
      ).body.number as number;
      await api()
        .post(`/api/repositories/${owner}/${repo}/issues/${number}/close`)
        .set('cookie', user.cookie)
        .expect(201);
      const db = app.get<Database>(DATABASE);
      const [{ id }] = await db
        .select({ id: schema.pullRequest.id })
        .from(schema.pullRequest)
        .innerJoin(
          schema.issue,
          eq(schema.issue.id, schema.pullRequest.issueId),
        )
        .where(
          and(
            eq(schema.pullRequest.headRef, 'legacy-gone'),
            eq(schema.pullRequest.baseRepositoryId, repositoryId),
          ),
        );
      await db
        .update(schema.pullRequest)
        .set({ closedBaseSha: null })
        .where(eq(schema.pullRequest.id, id));
      await push(':side');

      expect(await repair(id, true)).toEqual({ outcome: 'base-gone' });
    });
  });

  describe('deleting a branch a request compares', () => {
    const events = async (number: number) =>
      (
        await api()
          .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
          .expect(200)
      ).body.timeline
        .filter((item: { kind: string }) => item.kind === 'event')
        .map((item: { event: { type: string; commitSha: string | null } }) => ({
          type: item.event.type,
          commitSha: item.event.commitSha,
        }));

    it('closes a request whose head branch is deleted, and lets it reopen once restored', async () => {
      const head = await branch('dropped');
      const number = await open('dropped');
      await push(':dropped');

      expect((await settled(number, 'closed')).state).toBe('closed');
      expect(await events(number)).toContainEqual({
        type: 'head_ref_deleted',
        commitSha: head,
      });
      expect(await changed(number)).toEqual(['dropped.txt']);

      await push('dropped');
      await api()
        .patch(`/api/v3/repos/${owner}/${repo}/pulls/${number}`)
        .set('authorization', `token ${user.key}`)
        .send({ state: 'open' })
        .expect(200);
      expect((await pull(number)).state).toBe('open');
    });

    it('closes a request whose base branch is deleted', async () => {
      git('checkout', '-q', '-B', 'release', 'main');
      await push('release');
      git('checkout', '-q', '-B', 'onto-release', 'release');
      commit('onto-release.txt', 'onto release');
      await push('onto-release');
      git('checkout', '-q', 'main');
      const number = (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: 'release', base: 'release', head: 'onto-release' })
          .expect(201)
      ).body.number as number;
      await push(':release');

      expect((await settled(number, 'closed')).state).toBe('closed');
      expect(await changed(number)).toEqual(['onto-release.txt']);
    });

    it('records the deleted base before the close, by the pusher, as GitHub does', async () => {
      await branch('lower');
      git('checkout', '-q', '-B', 'upper', 'lower');
      commit('upper.txt', 'upper');
      await push('upper');
      git('checkout', '-q', 'main');
      await open('lower');
      const number = (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: 'upper', base: 'lower', head: 'upper' })
          .expect(201)
      ).body.number as number;
      await push(':lower');

      expect((await settled(number, 'closed')).state).toBe('closed');
      const { body } = await api()
        .get(`/api/repositories/${owner}/${repo}/issues/${number}/timeline`)
        .expect(200);
      const recorded = body.timeline
        .filter((item: { kind: string }) => item.kind === 'event')
        .map(
          (item: {
            event: { type: string; actorUsername: string; commitSha: unknown };
          }) => item.event,
        );
      expect(recorded.slice(-2)).toMatchObject([
        { type: 'base_ref_deleted', actorUsername: owner, commitSha: null },
        { type: 'closed' },
      ]);
    });

    it('records only the deleted head when the push deletes the head and the base', async () => {
      await branch('both-base');
      git('checkout', '-q', '-B', 'both-head', 'both-base');
      commit('both-head.txt', 'both head');
      await push('both-head');
      git('checkout', '-q', 'main');
      const number = (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: 'both', base: 'both-base', head: 'both-head' })
          .expect(201)
      ).body.number as number;
      await push(':both-base', ':both-head');

      expect((await settled(number, 'closed')).state).toBe('closed');
      const types = (await events(number)).map(
        (event: { type: string }) => event.type,
      );
      expect(types).toContain('head_ref_deleted');
      expect(types).not.toContain('base_ref_deleted');
    });

    it('records a head deleted in the push that merged it as the merge', async () => {
      await branch('landed');
      const number = await open('landed');
      git('merge', '-q', '--no-ff', '-m', 'merge landed', 'landed');
      const mergeCommit = git('rev-parse', 'HEAD');
      await push('main', ':landed');

      expect(await settled(number, 'merged')).toMatchObject({
        state: 'merged',
        mergeCommitSha: mergeCommit,
      });
      expect(await changed(number)).toEqual(['landed.txt']);
    });
  });

  describe('a stack whose requests merge by a push', () => {
    const v3 = (number: number) =>
      `/api/v3/repos/${owner}/${repo}/pulls/${number}`;
    const baseOf = async (number: number) =>
      (
        await api()
          .get(v3(number))
          .set('authorization', `token ${user.key}`)
          .expect(200)
      ).body.base.ref as string;
    /** `name` off `from`, with one file of its own, pushed, and a request from it into `from`. */
    const stacked = async (name: string, from: string) => {
      git('checkout', '-q', '-B', name, from);
      commit(`${name}.txt`, name);
      await push(name);
      git('checkout', '-q', 'main');
      return (
        await api()
          .post(pulls())
          .set('cookie', user.cookie)
          .send({ title: name, base: from, head: name })
          .expect(201)
      ).body.number as number;
    };
    const stack = async (numbers: number[]) =>
      (
        await api()
          .post(`/api/v3/repos/${owner}/${repo}/stacks`)
          .set('authorization', `token ${user.key}`)
          .send({ pull_requests: numbers })
          .expect(201)
      ).body.number as number;

    it('retargets the next request at the stack base once the bottom merges', async () => {
      const bottom = await stacked('a', 'main');
      const next = await stacked('b', 'a');
      await stack([bottom, next]);

      git('merge', '-q', '--no-ff', '-m', 'merge a', 'a');
      await push('main');

      expect((await settled(bottom, 'merged')).state).toBe('merged');
      expect(await baseOf(next)).toBe('main');
      const { body } = await api()
        .get(`/api/repositories/${owner}/${repo}/issues/${next}/timeline`)
        .expect(200);
      expect(
        body.timeline
          .filter(
            (item: { kind: string; event?: { type: string } }) =>
              item.kind === 'event' && item.event!.type === 'base_ref_changed',
          )
          .map((item: { event: unknown }) => item.event),
      ).toEqual([
        expect.objectContaining({
          details: { from: 'a', to: 'main' },
          actorUsername: '',
        }),
      ]);
      expect(await changed(next)).toEqual(['b.txt']);
    });

    it('leaves the stack as it is when a request is folded into the one below', async () => {
      const bottom = await stacked('fold-a', 'main');
      const middle = await stacked('fold-b', 'fold-a');
      const top = await stacked('fold-c', 'fold-b');
      const number = await stack([bottom, middle, top]);

      git('checkout', '-q', 'fold-a');
      git('merge', '-q', '--no-ff', '-m', 'fold b into a', 'fold-b');
      await push('fold-a');
      git('checkout', '-q', 'main');

      expect((await settled(middle, 'merged')).state).toBe('merged');
      expect(await baseOf(top)).toBe('fold-b');
      expect(await baseOf(bottom)).toBe('main');
      const { body } = await api()
        .get(`/api/v3/repos/${owner}/${repo}/stacks/${number}`)
        .set('authorization', `token ${user.key}`)
        .expect(200);
      expect(body.pull_requests).toHaveLength(3);
    });
  });
});
