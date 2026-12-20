import type { INestApplication } from '@nestjs/common';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type Database, type Pool, type PoolClient, schema } from '@ghost/db';
import { and, eq, sql } from 'drizzle-orm';

import {
  DATABASE,
  DATABASE_CONNECTION,
} from '../src/database/database.module.js';
import { StacksService } from '../src/resources/pull-requests/stacks.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Entry = { number: number; id: number };

/** The Stacks REST routes `gh stack` calls, over three chained branches `main ← a ← b ← c`. */
describe.skipIf(!hasBackends)('GitHub pull request stacks', () => {
  let app: INestApplication;
  let db: Database;
  let work: string;
  let owner: { cookie: string; key: string; userId: string };
  const username = `ghstacks${Date.now()}`;
  const repo = `/repos/${username}/tower`;
  const v3 = () => request(app.getHttpServer());
  const get = (path: string) =>
    v3().get(`/api/v3${path}`).set('authorization', `token ${owner.key}`);
  const post = (path: string, body: object = {}) =>
    v3()
      .post(`/api/v3${path}`)
      .set('authorization', `token ${owner.key}`)
      .send(body);

  beforeAll(async () => {
    let origin: string;
    ({ app, origin } = await startApp());
    db = app.get<Database>(DATABASE);
    owner = await signUp(app, username);
    await v3()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: 'tower', visibility: 'public' })
      .expect(201);

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-stacks-'));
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
    ])
      await post(`${repo}/pulls`, { title: `Land ${head}`, head, base }).expect(
        201,
      );
  }, 120_000);

  /** Connections holding merges' locks, as the instances running them would. */
  const owners = new Map<string, PoolClient>();

  afterAll(async () => {
    for (const client of owners.values()) client.release(true);
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  /** A pending merge whose owner is still running it: settlement leaves it be while its lock is held. */
  const pendingMerge = async (pull: {
    id: string;
    headSha: string;
    stackId?: string;
  }) => {
    const [row] = await db
      .insert(schema.pullRequestMergeRequest)
      .values({
        pullRequestId: pull.id,
        stackId: pull.stackId,
        requesterId: owner.userId,
        mergeMethod: 'merge',
        mergeAction: 'direct_merge',
        expectedHeadSha: pull.headSha,
      })
      .returning({ id: schema.pullRequestMergeRequest.id });
    const client = await app
      .get<{ pool: Pool }>(DATABASE_CONNECTION)
      .pool.connect();
    await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [
      row!.id,
    ]);
    owners.set(row!.id, client);
    return row!.id;
  };

  const numbers = (body: { pull_requests: Entry[] }) =>
    body.pull_requests.map((entry) => entry.number);

  let added: unknown;
  /** The first stack's number, taken from the issue sequence after #1–#3. */
  let first: number;
  /** The first stack's REST id, which GitHub's timeline names it by. */
  let firstId: number;
  /** The stack holding #2 with a pending merge. */
  let pending: number;

  it('creates a stack from the bottom up', async () => {
    const { body, headers } = await post(`${repo}/stacks`, {
      pull_requests: [1, 2],
    }).expect(201);
    expect(body).toMatchObject({
      id: expect.any(Number),
      number: 4,
      node_id: expect.stringMatching(/^PRS_/),
      url: expect.stringMatching(new RegExp(`${repo}/stacks/4$`)),
      base: { ref: 'main' },
      open: true,
      created_at: expect.any(String),
    });
    expect(headers.location).toBe(body.url);
    first = body.number;
    firstId = body.id;
    expect(numbers(body)).toEqual([1, 2]);
    expect(body.pull_requests[1]).toMatchObject({
      id: expect.any(Number),
      node_id: expect.stringMatching(/^PR_/),
      url: expect.stringMatching(new RegExp(`${repo}/pulls/2$`)),
      html_url: expect.stringMatching(/\/tower\/pull\/2$/),
      title: 'Land b',
      state: 'open',
      draft: false,
      merged_at: null,
      user: expect.objectContaining({ login: username }),
      head: {
        ref: 'b',
        sha: expect.stringMatching(/^[0-9a-f]{40}$/),
        repo: {
          id: expect.any(Number),
          url: expect.any(String),
          name: 'tower',
        },
      },
      base: {
        ref: 'a',
        sha: expect.stringMatching(/^[0-9a-f]{40}$/),
        repo: expect.objectContaining({ name: 'tower' }),
      },
    });
    // The same integer id the pulls routes answer.
    expect(body.pull_requests[1].id).toBe(
      (await get(`${repo}/pulls/2`).expect(200)).body.id,
    );
  });

  it('refuses a request already in a stack, and a broken chain', async () => {
    expect(
      (await post(`${repo}/stacks`, { pull_requests: [1, 2] }).expect(422))
        .body,
    ).toMatchObject({ message: 'Pull request #1 is already in a stack' });
    await post(`${repo}/stacks`, { pull_requests: [1, 3] }).expect(422);
  });

  it('takes stack numbers from the issue sequence, as GitHub does', async () => {
    await get(`${repo}/issues/${first}`).expect(404);
    const { body } = await post(`${repo}/issues`, { title: 'After' }).expect(
      201,
    );
    expect(body.number).toBe(first + 1);
  });

  it('adds to the top of a stack', async () => {
    const { body } = await post(`${repo}/stacks/${first}/add`, {
      pull_requests: [3],
    }).expect(200);
    expect(numbers(body)).toEqual([1, 2, 3]);
    added = body;
  });

  it('lists the stacks a request is in, with minimal entries', async () => {
    const { body } = await get(`${repo}/stacks?pull_request=3`).expect(200);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({ number: first, open: true });
    for (const entry of body[0].pull_requests)
      expect(Object.keys(entry).sort()).toEqual([
        'draft',
        'head',
        'merged_at',
        'number',
        'state',
      ]);
    expect(body[0].pull_requests[2]).toEqual({
      number: 3,
      state: 'open',
      draft: false,
      merged_at: null,
      head: { ref: 'c', sha: expect.stringMatching(/^[0-9a-f]{40}$/) },
    });
    expect(
      (await get(`${repo}/stacks?pull_request=3&per_page=1&page=2`).expect(200))
        .body,
    ).toEqual([]);
  });

  it('reads one stack, and 404s a missing one', async () => {
    expect((await get(`${repo}/stacks/${first}`).expect(200)).body).toEqual(
      added,
    );
    expect((await get(`${repo}/stacks/9`).expect(404)).body).toMatchObject({
      message: 'Not Found',
    });
  });

  it('answers 409 while another writer holds the stack', async () => {
    const { id } = added as { id: number };
    let answered: number | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select id from pull_request_stack where numeric_id = ${id} for update`,
      );
      answered = (
        await post(`${repo}/stacks/${first}/add`, { pull_requests: [4] })
      ).status;
    });
    expect(answered).toBe(409);
  });

  it('dissolves a stack once every entry is removed', async () => {
    const response = await post(`${repo}/stacks/${first}/unstack`).expect(204);
    expect(response.text).toBe('');
    await get(`${repo}/stacks/${first}`).expect(404);
  });

  it('keeps merged entries when unstacking, and refuses when nothing is left to remove', async () => {
    const { body: stack } = await post(`${repo}/stacks`, {
      pull_requests: [1, 2],
    }).expect(201);
    await v3()
      .post(`/api/repositories/${username}/tower/pulls/1/merge`)
      .set('cookie', owner.cookie)
      .send({ method: 'merge' })
      .expect(201);

    const { body } = await post(
      `${repo}/stacks/${stack.number}/unstack`,
    ).expect(200);
    expect(numbers(body)).toEqual([1]);
    expect(body.open).toBe(false);
    expect(body.pull_requests[0]).toMatchObject({
      state: 'closed',
      merged_at: expect.any(String),
    });

    expect(
      (await post(`${repo}/stacks/${stack.number}/unstack`).expect(422)).body,
    ).toMatchObject({
      message: 'Every pull request in this stack is merged or being merged',
    });
  });

  it('keeps an entry with a pending merge', async () => {
    const { body: stack } = await post(`${repo}/stacks`, {
      pull_requests: [2, 3],
    }).expect(201);
    const [pull] = await db
      .select({
        id: schema.pullRequest.id,
        headSha: schema.pullRequest.headSha,
        stackId: schema.pullRequestStack.id,
      })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .innerJoin(
        schema.pullRequestStack,
        eq(schema.pullRequestStack.numericId, stack.id),
      )
      .where(eq(schema.issue.numericId, stack.pull_requests[0].id));
    await pendingMerge(pull!);

    const { body } = await post(
      `${repo}/stacks/${stack.number}/unstack`,
    ).expect(200);
    expect(numbers(body)).toEqual([2]);
    pending = stack.number;
    expect(
      (await app.get(StacksService).stackOf([pull!.id])).get(pull!.id),
    ).toEqual({
      ghostId: expect.stringMatching(/^prs_/),
      id: stack.id,
      number: stack.number,
      size: 1,
      position: 1,
      // #1 merged from the stack below, so #2 was retargeted to main
      baseRef: 'main',
    });
  });

  it('keeps every entry below a pending merge, and refuses when that leaves nothing to remove', async () => {
    // The pending stack holds #2, whose merge is still pending; #3 goes back on top and its own merge goes pending instead.
    const { body: stack } = await post(`${repo}/stacks/${pending}/add`, {
      pull_requests: [3],
    }).expect(200);
    expect(numbers(stack)).toEqual([2, 3]);
    const [lower, upper] = await Promise.all(
      stack.pull_requests.map(async (entry: Entry) => {
        const [row] = await db
          .select({
            id: schema.pullRequest.id,
            headSha: schema.pullRequest.headSha,
          })
          .from(schema.pullRequest)
          .innerJoin(
            schema.issue,
            eq(schema.issue.id, schema.pullRequest.issueId),
          )
          .where(eq(schema.issue.numericId, entry.id));
        return row!;
      }),
    );
    await db
      .update(schema.pullRequestMergeRequest)
      .set({ status: 'failed' })
      .where(eq(schema.pullRequestMergeRequest.pullRequestId, lower.id));
    const merge = await pendingMerge(upper);

    await post(`${repo}/stacks/${pending}/unstack`).expect(422);
    expect(
      numbers((await get(`${repo}/stacks/${pending}`).expect(200)).body),
    ).toEqual([2, 3]);

    // Its owner gone, the merge holds nothing: unstack settles it first and takes every entry out.
    owners.get(merge)!.release(true);
    owners.delete(merge);
    await post(`${repo}/stacks/${pending}/unstack`).expect(204);
    await get(`${repo}/stacks/${pending}`).expect(404);
    const [settled] = await db
      .select({
        status: schema.pullRequestMergeRequest.status,
        message: schema.pullRequestMergeRequest.message,
      })
      .from(schema.pullRequestMergeRequest)
      .where(eq(schema.pullRequestMergeRequest.id, merge));
    expect(settled).toEqual({
      status: 'failed',
      message: 'The merge was interrupted; try again.',
    });
  });

  it("records joining and leaving a stack on the request's timeline", async () => {
    const { body } = await v3()
      .get(`/api/repositories/${username}/tower/issues/2/timeline`)
      .set('cookie', owner.cookie)
      .expect(200);
    const events = body.timeline
      .filter(
        (item: { kind: string; event?: { type: string } }) =>
          item.kind === 'event' &&
          ['added_to_stack', 'removed_from_stack'].includes(item.event!.type),
      )
      .map((item: { event: { type: string; details: unknown } }) => item.event);
    expect(events.slice(0, 2)).toMatchObject([
      {
        type: 'added_to_stack',
        details: { stackNumber: first, stackNumericId: firstId },
      },
      {
        type: 'removed_from_stack',
        details: { stackNumber: first, stackNumericId: firstId },
      },
    ]);
  });

  it('refuses a stack while the repository is being imported, since an import writes issue numbers', async () => {
    const [repository] = await db
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .where(
        and(
          eq(schema.repository.slug, 'tower'),
          eq(schema.user.username, username),
        ),
      );
    await db.insert(schema.repositoryImport).values({
      repositoryId: repository!.id,
      requestedById: owner.userId,
      source: 'octo/tower',
      // Pending, but not due, so a running dispatcher cannot claim and fail it mid-test.
      nextAttemptAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    try {
      expect(
        (await post(`${repo}/stacks`, { pull_requests: [2, 3] }).expect(409))
          .body,
      ).toMatchObject({
        message: 'This repository is still being imported from GitHub',
      });
    } finally {
      await db
        .delete(schema.repositoryImport)
        .where(eq(schema.repositoryImport.repositoryId, repository!.id));
    }
  });

  it('numbers a stack past an API from before 0094 still counting on the old stack counter, and keeps that counter past it', async () => {
    const [repository] = await db
      .select({
        id: schema.repository.id,
        lastIssueNumber: schema.repository.lastIssueNumber,
      })
      .from(schema.repository)
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .where(
        and(
          eq(schema.repository.slug, 'tower'),
          eq(schema.user.username, username),
        ),
      );
    const ahead = repository!.lastIssueNumber + 5;
    await db
      .update(schema.repository)
      .set({ lastStackNumber: ahead })
      .where(eq(schema.repository.id, repository!.id));

    const { body } = await post(`${repo}/stacks`, {
      pull_requests: [2, 3],
    }).expect(201);
    expect(body.number).toBe(ahead + 1);
    const [counters] = await db
      .select({
        lastIssueNumber: schema.repository.lastIssueNumber,
        lastStackNumber: schema.repository.lastStackNumber,
      })
      .from(schema.repository)
      .where(eq(schema.repository.id, repository!.id));
    expect(counters).toEqual({
      lastIssueNumber: ahead + 1,
      lastStackNumber: ahead + 1,
    });
    await post(`${repo}/stacks/${body.number}/unstack`).expect(204);
  });

  it('refuses an anonymous write as the pulls routes do', async () => {
    const pulls = await v3()
      .post(`/api/v3${repo}/pulls`)
      .send({ title: 'x', head: 'c', base: 'b' });
    const stacks = await v3()
      .post(`/api/v3${repo}/stacks`)
      .send({ pull_requests: [1, 2] });
    expect([401, 404]).toContain(stacks.status);
    expect(stacks.status).toBe(pulls.status);
  });
});
