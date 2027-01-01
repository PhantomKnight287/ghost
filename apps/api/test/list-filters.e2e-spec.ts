import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasBackends, signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };

/** What a repository's issue and pull request lists can be narrowed by. */
describe.skipIf(!hasBackends)('list filters', () => {
  let app: INestApplication;
  let ada: Account;
  let bob: Account;
  let work: string;
  let repo: string;
  const stamp = Date.now();
  const api = () => request(app.getHttpServer());

  /** Pull request titles the filters find, in order. */
  const pulls = async (
    query: Record<string, string | string[]>,
    cookie = ada.cookie,
  ) => {
    const { body } = await api()
      .get(`/api/repositories/${repo}/pulls`)
      .query(query)
      .set('cookie', cookie)
      .expect(200);
    return body as {
      pullRequests: {
        title: string;
        commentCount: number;
        labels: { name: string }[];
      }[];
      total: number;
      openCount: number;
      closedCount: number;
      mergedCount: number;
      nextCursor: string | null;
    };
  };
  const titles = async (
    query: Record<string, string | string[]>,
    cookie?: string,
  ) => (await pulls(query, cookie)).pullRequests.map(({ title }) => title);
  const issues = async (query: Record<string, string>, cookie = ada.cookie) => {
    const { body } = await api()
      .get(`/api/repositories/${repo}/issues`)
      .query(query)
      .set('cookie', cookie)
      .expect(200);
    return (body.issues as { title: string }[]).map(({ title }) => title);
  };
  const post = (who: Account, at: string, body: object) =>
    api()
      .post(`/api/repositories/${repo}${at}`)
      .set('cookie', who.cookie)
      .send(body);

  beforeAll(async () => {
    const started = await startApp();
    app = started.app;
    const account = async (name: string) => {
      const username = `${name}${stamp}`;
      return { ...(await signUp(app, username)), username };
    };
    ada = await account('lfada');
    bob = await account('lfbob');
    await api()
      .post('/api/repositories')
      .set('cookie', ada.cookie)
      .send({ name: 'filters', visibility: 'public' })
      .expect(201);
    repo = `${ada.username}/filters`;

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-filters-'));
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
        { cwd: work },
      );
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(work, 'a.txt'), 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    const branches = ['parser', 'docs', 'merged', 'closed'];
    for (const branch of branches) {
      git('checkout', '-q', '-b', branch, 'main');
      writeFileSync(path.join(work, `${branch}.txt`), `${branch}\n`);
      git('add', '.');
      git('commit', '-q', '-m', branch);
    }
    // The server runs in this process, so the push must not block the event loop.
    await promisify(execFile)(
      'git',
      [
        'push',
        '-q',
        `${started.origin.replace('://', `://${ada.username}:${ada.key}@`)}/${repo}.git`,
        'main',
        ...branches,
      ],
      { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    );

    for (const name of ['bug', 'help wanted', 'a, b'])
      await post(ada, '/labels', { name, color: 'd73a4a' });
    // Numbers 1 to 4, oldest first.
    for (const [head, title, who] of [
      ['parser', 'Fix the parser', bob],
      ['docs', 'Write docs', ada],
      ['merged', 'Merged work', ada],
      ['closed', 'Closed work', ada],
    ] as const)
      await post(who, '/pulls', {
        title,
        body: head === 'docs' ? 'mentions 100% coverage' : undefined,
        base: 'main',
        head,
      }).expect(201);
    await post(ada, '/pulls/3/merge', { method: 'merge' }).expect(201);
    await api()
      .patch(`/api/repositories/${repo}/pulls/4/close`)
      .set('cookie', ada.cookie)
      .expect(200);

    await api()
      .put(`/api/repositories/${repo}/issues/1/labels`)
      .set('cookie', ada.cookie)
      .send({ names: ['bug', 'help wanted', 'a, b'] })
      .expect(200);
    await api()
      .put(`/api/repositories/${repo}/issues/2/assignees`)
      .set('cookie', ada.cookie)
      .send({ usernames: [ada.username] })
      .expect(200);
    await post(ada, '/issues/1/comments', { body: 'Looking' }).expect(201);

    await post(ada, '/issues', {
      title: 'Assigned issue',
      assignees: [ada.username],
    }).expect(201);
    await post(bob, '/issues', { title: 'Loose issue' }).expect(201);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('narrows pull requests by text, author, assignee and every label named', async () => {
    expect(await titles({ q: 'PARSER' })).toEqual(['Fix the parser']);
    expect(await titles({ q: '100%' })).toEqual(['Write docs']);
    expect(await titles({ author: bob.username })).toEqual(['Fix the parser']);
    expect(await titles({ assignee: ada.username })).toEqual(['Write docs']);
    expect(await titles({ labels: 'bug,help wanted' })).toEqual([
      'Fix the parser',
    ]);
  });

  it('takes labels one by one, so that a name may hold a comma', async () => {
    expect(await titles({ label: 'a, b' })).toEqual(['Fix the parser']);
    expect(await titles({ label: ['a, b', 'bug'] })).toEqual([
      'Fix the parser',
    ]);
    expect(await titles({ label: ['a, b', 'missing'] })).toEqual([]);
    expect(await titles({ label: ['bug', 'BUG'], labels: 'Bug' })).toEqual([
      'Fix the parser',
    ]);
  });

  it('gives gh the same filters inside a search', async () => {
    const found = async (query: string, extra = {}) => {
      const { body } = await api()
        .get('/api/v3/search/issues')
        .query({ q: `repo:${repo} ${query}`, ...extra })
        .set('authorization', `token ${ada.key}`)
        .expect(200);
      return (body.items as { title: string }[]).map(({ title }) => title);
    };
    expect(await found('is:issue no:assignee')).toEqual(['Loose issue']);
    expect(await found('label:"a, b"')).toEqual(['Fix the parser']);
    expect(await found('review:none is:open sort:created-asc')).toEqual([
      'Fix the parser',
      'Write docs',
    ]);
    expect(await found('is:issue review:none')).toEqual([]);
    expect(await found('is:open is:pr sort:comments')).toEqual([
      'Fix the parser',
      'Write docs',
    ]);
    expect(
      await found('is:open is:pr sort:comments', {
        sort: 'created',
        order: 'desc',
      }),
    ).toEqual(['Write docs', 'Fix the parser']);
  });

  it('pages a GraphQL search in the order its sort asks for', async () => {
    const page = async (after: string | null) => {
      const { body } = await api()
        .post('/api/graphql')
        .set('authorization', `token ${ada.key}`)
        .send({
          query:
            'query ($q: String!, $after: String) { search(type: ISSUE, query: $q, first: 1, after: $after) { edges { cursor node { ... on PullRequest { title } } } } }',
          variables: { q: `repo:${repo} is:pr is:open sort:comments`, after },
        })
        .expect(200);
      return body.data.search.edges[0] as {
        cursor: string;
        node: { title: string };
      };
    };
    const first = await page(null);
    expect(first.node.title).toBe('Fix the parser');
    expect((await page(first.cursor)).node.title).toBe('Write docs');
  });

  it('finds no pull request for a person or label that does not exist', async () => {
    expect(await pulls({ author: `nobody${stamp}` })).toMatchObject({
      pullRequests: [],
      openCount: 0,
      closedCount: 0,
      mergedCount: 0,
    });
    expect(await titles({ labels: 'bug,missing' })).toEqual([]);
  });

  it('reads @me as whoever asks, and as nobody when signed out', async () => {
    expect(await titles({ author: '@me' }, bob.cookie)).toEqual([
      'Fix the parser',
    ]);
    expect(await titles({ author: '@me' }, '')).toEqual([]);
    expect(await issues({ assignee: '@me' })).toEqual(['Assigned issue']);
    expect(await issues({ author: '@me' }, bob.cookie)).toEqual([
      'Loose issue',
    ]);
  });

  it('keeps what nobody is assigned to', async () => {
    expect(await issues({ assignee: 'none' })).toEqual(['Loose issue']);
    expect(await titles({ assignee: 'none' })).toEqual(['Fix the parser']);
  });

  it('counts a merged pull request as closed only when asked to', async () => {
    expect(await titles({ state: 'closed' })).toEqual(['Closed work']);
    const both = await pulls({ state: 'closed', includeMerged: 'true' });
    expect(both.pullRequests.map(({ title }) => title)).toEqual([
      'Closed work',
      'Merged work',
    ]);
    expect(both).toMatchObject({
      total: 2,
      openCount: 2,
      closedCount: 2,
      mergedCount: 1,
    });
    expect((await pulls({ state: 'closed' })).total).toBe(1);
    expect((await pulls({ state: 'all' })).total).toBe(4);
    const unmerged = await pulls({ state: 'all', includeMerged: 'false' });
    expect(unmerged.pullRequests.map(({ title }) => title)).toEqual([
      'Closed work',
      'Write docs',
      'Fix the parser',
    ]);
    expect(unmerged.total).toBe(3);
  });

  it('counts each state under the other filters', async () => {
    expect(await pulls({ author: ada.username })).toMatchObject({
      total: 1,
      openCount: 1,
      closedCount: 2,
      mergedCount: 1,
    });
  });

  it('sorts pull requests, and pages in that order', async () => {
    expect(await titles({ direction: 'asc' })).toEqual([
      'Fix the parser',
      'Write docs',
    ]);
    const first = await pulls({ sort: 'comments', limit: '1' });
    expect(first.pullRequests).toMatchObject([
      {
        title: 'Fix the parser',
        commentCount: 1,
        labels: expect.arrayContaining([
          expect.objectContaining({ name: 'bug' }),
        ]),
      },
    ]);
    expect(
      await titles({
        sort: 'comments',
        limit: '1',
        cursor: first.nextCursor!,
      }),
    ).toEqual(['Write docs']);
  });

  it('counts what is open with the repository itself', async () => {
    const { body } = await api()
      .get(`/api/repositories/${repo}`)
      .set('cookie', bob.cookie)
      .expect(200);
    expect(body).toMatchObject({
      openIssueCount: 2,
      openPullRequestCount: 2,
      import: null,
    });
  });

  it("follows each reviewer's latest verdict", async () => {
    const standing = async () => ({
      none: await titles({ review: 'none' }),
      approved: await titles({ review: 'approved' }),
      changes_requested: await titles({ review: 'changes_requested' }),
    });
    const review = (who: Account, number: number, state: string) =>
      post(who, `/pulls/${number}/reviews`, {
        state,
        body: 'Reviewed',
      }).expect(201);

    await review(bob, 2, 'changes_requested');
    expect(await standing()).toEqual({
      none: ['Fix the parser'],
      approved: [],
      changes_requested: ['Write docs'],
    });
    const approval = await review(bob, 2, 'approved');
    expect(await standing()).toEqual({
      none: ['Fix the parser'],
      approved: ['Write docs'],
      changes_requested: [],
    });
    await post(ada, `/pulls/2/reviews/${approval.body.id}/dismiss`, {
      message: 'Stale',
    }).expect(201);
    expect(await standing()).toEqual({
      none: ['Write docs', 'Fix the parser'],
      approved: [],
      changes_requested: [],
    });
  });
});
