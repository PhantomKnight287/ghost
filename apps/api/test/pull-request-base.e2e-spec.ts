import type { INestApplication } from '@nestjs/common';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { type Database, schema } from '@ghost/db';
import { and, eq, sql } from 'drizzle-orm';

import { DATABASE } from '../src/database/database.module.js';
import { IssuesService } from '../src/resources/issues/issues.service.js';
import { PullRequestsService } from '../src/resources/pull-requests/pull-requests.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

/** Changing a pull request's base, and `stack` on the REST pull request, over branches `main ← a ← b ← c`. */
describe.skipIf(!hasBackends)('Pull request base changes', () => {
  let app: INestApplication;
  let db: Database;
  let work: string;
  let owner: { cookie: string; key: string; userId: string };
  const username = `prbase${Date.now()}`;
  const repo = `/repos/${username}/tower`;
  const v3 = () => request(app.getHttpServer());
  const get = (path: string) =>
    v3().get(`/api/v3${path}`).set('authorization', `token ${owner.key}`);
  const send = (method: 'post' | 'patch', path: string, body: object = {}) =>
    v3()
      [method](`/api/v3${path}`)
      .set('authorization', `token ${owner.key}`)
      .send(body);
  const filenames = async (number: number) =>
    (await get(`${repo}/pulls/${number}/files`).expect(200)).body.map(
      (file: { filename: string }) => file.filename,
    );

  let origin: string;
  /** A request of its own, from a new branch at `c` onto `base`, so a test leans on nothing an earlier one left behind. */
  const ownPull = async (branch: string, base: string) => {
    await promisify(execFile)(
      'git',
      [
        'push',
        '-q',
        `${origin.replace('://', `://${username}:${owner.key}@`)}/${username}/tower.git`,
        `c:refs/heads/${branch}`,
      ],
      { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    );
    const { body } = await send('post', `${repo}/pulls`, {
      title: `Land ${branch}`,
      head: branch,
      base,
    }).expect(201);
    return body.number as number;
  };

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    db = app.get<Database>(DATABASE);
    owner = await signUp(app, username);
    await v3()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: 'tower', visibility: 'public' })
      .expect(201);

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-pr-base-'));
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        [
          '-c',
          'user.name=E2E',
          '-c',
          `user.email=${username}@example.com`,
          ...args,
        ],
        { cwd: work },
      );
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(work, 'base.txt'), 'base\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    for (const [branch, from] of [
      ['a', 'main'],
      ['b', 'a'],
      ['c', 'b'],
    ] as const) {
      git('checkout', '-q', '-b', branch, from);
      writeFileSync(path.join(work, `${branch}.txt`), `${branch}\n`);
      git('add', '.');
      git('commit', '-q', '-m', `Add ${branch}`);
    }
    // The server runs in this process, so the push must not block the event loop.
    await promisify(execFile)(
      'git',
      [
        'push',
        '-q',
        `${origin.replace('://', `://${username}:${owner.key}@`)}/${username}/tower.git`,
        'main',
        'a',
        'b',
        'c',
      ],
      { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    );
    for (const [head, base] of [
      ['a', 'main'],
      ['b', 'a'],
      ['c', 'b'],
      ['c', 'main'],
    ])
      await send('post', `${repo}/pulls`, {
        title: `Land ${head} on ${base}`,
        head,
        base,
      }).expect(201);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('answers stack null on unstacked requests', async () => {
    const { body } = await get(`${repo}/pulls`).expect(200);
    expect(body).toHaveLength(4);
    for (const pull of body) expect(pull.stack).toBeNull();
    expect((await get(`${repo}/pulls/2`).expect(200)).body.stack).toBeNull();
  });

  it('changes the base of an unstacked request, records it and recomputes the range', async () => {
    expect(await filenames(2)).toEqual(['b.txt']);
    const { body } = await send('patch', `${repo}/pulls/2`, {
      base: 'main',
    }).expect(200);
    expect(body.base).toMatchObject({ ref: 'main' });

    const timeline = await v3()
      .get(`/api/repositories/${username}/tower/issues/2/timeline`)
      .set('cookie', owner.cookie)
      .expect(200);
    expect(
      timeline.body.timeline
        .filter(
          (item: { kind: string; event?: { type: string } }) =>
            item.kind === 'event' && item.event!.type === 'base_ref_changed',
        )
        .map((item: { event: unknown }) => item.event),
    ).toEqual([
      expect.objectContaining({
        type: 'base_ref_changed',
        details: { from: 'a', to: 'main' },
      }),
    ]);
    expect((await filenames(2)).sort()).toEqual(['a.txt', 'b.txt']);

    const issueId = await issueIdOf(2);
    const edited = await db
      .select({ changes: sql`${schema.outboxEvent.payload}->'changes'` })
      .from(schema.outboxEvent)
      .where(
        and(
          eq(schema.outboxEvent.type, 'issue.edited'),
          sql`${schema.outboxEvent.payload}->>'issueId' = ${issueId}`,
        ),
      );
    expect(edited).toEqual([{ changes: { base: { from: 'a', to: 'main' } } }]);
  });

  it('refuses a base that is not a branch of the repository', async () => {
    const { body } = await send('patch', `${repo}/pulls/2`, {
      base: 'missing',
    }).expect(422);
    expect(body.errors).toEqual([
      { resource: 'PullRequest', field: 'base', code: 'invalid' },
    ]);
  });

  it('refuses a base equal to the head', async () => {
    const { body } = await send('patch', `${repo}/pulls/2`, {
      base: 'b',
    }).expect(422);
    expect(body.message).toBe('The base branch cannot be the head branch');
  });

  it('refuses a base another open request already compares the head with', async () => {
    const { body } = await send('patch', `${repo}/pulls/3`, {
      base: 'main',
    }).expect(422);
    expect(body.message).toBe(
      'These branches already have an open pull request: #4',
    );
  });

  it('refuses a base another open request took between the check and the change', async () => {
    const service = app.get(PullRequestsService);
    // The check inside the transaction passing stands in for #4 being opened right after it.
    const spy = vi
      .spyOn(
        service as unknown as { refuseDuplicate: () => Promise<void> },
        'refuseDuplicate',
      )
      .mockResolvedValueOnce(undefined);
    try {
      const { body } = await send('patch', `${repo}/pulls/3`, {
        base: 'main',
      }).expect(422);
      expect(body.message).toBe(
        'These branches already have an open pull request: #4',
      );
    } finally {
      spy.mockRestore();
    }
    expect((await get(`${repo}/pulls/3`).expect(200)).body.base.ref).toBe('b');
  });

  it('refuses to change the base of a closed request', async () => {
    await send('patch', `${repo}/pulls/4`, { state: 'closed' }).expect(200);
    await send('patch', `${repo}/pulls/4`, { base: 'a' }).expect(422);
    expect((await get(`${repo}/pulls/4`).expect(200)).body.base.ref).toBe(
      'main',
    );
  });

  it("changes the base through Ghost's own update", async () => {
    const { body } = await v3()
      .patch(`/api/repositories/${username}/tower/pulls/2`)
      .set('cookie', owner.cookie)
      .send({ base: 'a' })
      .expect(200);
    expect(body.base.ref).toBe('a');
    expect(await filenames(2)).toEqual(['b.txt']);
  });

  it('records nothing when the base asked for is the current one', async () => {
    const changes = async () =>
      (
        await db
          .select({ id: schema.issueEvent.id })
          .from(schema.issueEvent)
          .where(
            and(
              eq(schema.issueEvent.issueId, await issueIdOf(2)),
              eq(schema.issueEvent.type, 'base_ref_changed'),
            ),
          )
      ).length;
    const before = await changes();
    const { body } = await send('patch', `${repo}/pulls/2`, {
      base: 'a',
    }).expect(200);
    expect(body.base.ref).toBe('a');
    // Straight to the service, as a PATCH racing another to the same base reaches it.
    await app.get(PullRequestsService).changeBase({
      username,
      repo: 'tower',
      number: 2,
      requesterId: owner.userId,
      base: 'a',
    });
    expect(await changes()).toBe(before);
  });

  it('changes the base through the updatePullRequest mutation, as gh pr edit --base does', async () => {
    const id = (await get(`${repo}/pulls/3`).expect(200)).body.node_id;
    const { body } = await v3()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `mutation { updatePullRequest(input: { pullRequestId: "${id}", baseRefName: "a" }) { pullRequest { baseRefName } } }`,
      })
      .expect(200);
    expect(body.data.updatePullRequest.pullRequest.baseRefName).toBe('a');
  });

  it('refuses to change the base of a stacked request, and carries its stack', async () => {
    const { body: stack } = await send('post', `${repo}/stacks`, {
      pull_requests: [1, 2],
    }).expect(201);
    const { body } = await send('patch', `${repo}/pulls/2`, {
      base: 'main',
    }).expect(422);
    expect(body.message).toBe(
      'Cannot change the base of a pull request in a stack',
    );

    const mainTip = execFileSync('git', ['rev-parse', 'main'], { cwd: work })
      .toString()
      .trim();
    const pull = (await get(`${repo}/pulls/2`).expect(200)).body;
    expect(pull.base.ref).toBe('a');
    expect(pull.stack).toEqual({
      id: expect.any(Number),
      number: stack.number,
      size: 2,
      position: 2,
      base: { ref: 'main', sha: mainTip },
    });
    const list = (await get(`${repo}/pulls`).expect(200)).body as {
      number: number;
      stack: { position: number } | null;
    }[];
    expect(
      list.map((entry) => [entry.number, entry.stack?.position ?? null]),
    ).toEqual([
      [3, null],
      [2, 2],
      [1, 1],
    ]);
  });

  it('stores a base given as a full branch ref by its branch name, and refuses anything but an exact branch', async () => {
    const number = await ownPull('full-ref', 'a');
    const { body } = await send('patch', `${repo}/pulls/${number}`, {
      base: 'refs/heads/b',
    }).expect(200);
    expect(body.base.ref).toBe('b');
    const changes = await db
      .select({ details: schema.issueEvent.details })
      .from(schema.issueEvent)
      .where(
        and(
          eq(schema.issueEvent.issueId, await issueIdOf(number)),
          eq(schema.issueEvent.type, 'base_ref_changed'),
        ),
      );
    expect(changes).toEqual([{ details: { from: 'a', to: 'b' } }]);

    // A tag, and a revision of a branch that names a commit but no branch.
    for (const base of ['refs/tags/b', 'main~1']) {
      const refused = await send('patch', `${repo}/pulls/${number}`, {
        base,
      }).expect(422);
      expect(refused.body.errors).toEqual([
        { resource: 'PullRequest', field: 'base', code: 'invalid' },
      ]);
    }
    expect(
      (await get(`${repo}/pulls/${number}`).expect(200)).body.base.ref,
    ).toBe('b');
  });

  it('refuses a null base or title before changing anything', async () => {
    const number = await ownPull('null-fields', 'a');
    await send('patch', `${repo}/pulls/${number}`, { base: null }).expect(422);
    await send('patch', `${repo}/pulls/${number}`, {
      base: 'main',
      title: null,
    }).expect(422);
    await v3()
      .patch(`/api/repositories/${username}/tower/pulls/${number}`)
      .set('cookie', owner.cookie)
      .send({ base: null })
      .expect(400);
    await v3()
      .patch(`/api/repositories/${username}/tower/pulls/${number}`)
      .set('cookie', owner.cookie)
      .send({ base: 'main', title: null })
      .expect(400);
    expect(
      (await get(`${repo}/pulls/${number}`).expect(200)).body.base.ref,
    ).toBe('a');
  });

  it('commits a retarget together with the edits sent with it, or neither, telling webhooks once', async () => {
    const number = await ownPull('atomic-edit', 'a');
    const issueId = await issueIdOf(number);
    const edits = async () =>
      (
        await db
          .select({ id: schema.outboxEvent.id })
          .from(schema.outboxEvent)
          .where(
            and(
              eq(schema.outboxEvent.type, 'issue.edited'),
              sql`${schema.outboxEvent.payload}->>'issueId' = ${issueId}`,
            ),
          )
      ).length;
    const issues = app.get(IssuesService);
    const edit = issues.editIssue.bind(issues);
    const spy = vi
      .spyOn(issues, 'editIssue')
      .mockImplementationOnce(async (params) => ({
        ...(await edit(params)),
        write: async () => {
          throw new Error('the edit failed');
        },
      }));
    try {
      await send('patch', `${repo}/pulls/${number}`, {
        base: 'main',
        title: 'Renamed',
      }).expect(500);
    } finally {
      spy.mockRestore();
    }
    const unchanged = (await get(`${repo}/pulls/${number}`).expect(200)).body;
    expect([unchanged.base.ref, unchanged.title]).toEqual([
      'a',
      'Land atomic-edit',
    ]);

    const before = await edits();
    const { body } = await send('patch', `${repo}/pulls/${number}`, {
      base: 'main',
      title: 'Renamed',
    }).expect(200);
    expect([body.base.ref, body.title]).toEqual(['main', 'Renamed']);
    expect(await edits()).toBe(before + 1);
  });

  async function issueIdOf(number: number) {
    const [row] = await db
      .select({ id: schema.issue.id })
      .from(schema.issue)
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.issue.repositoryId),
      )
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .where(
        and(
          eq(schema.user.username, username),
          eq(schema.issue.number, number),
        ),
      );
    return row!.id;
  }
});
