import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Database, type Pool, type PoolClient, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import {
  DATABASE,
  DATABASE_CONNECTION,
  MERGE_LOCK_POOL,
} from '../src/database/database.module.js';
import { finishMergeRequest } from '../src/lib/pull-requests/settle-merge-request.js';
import { MergeRequestsService } from '../src/resources/pull-requests/merge-requests.service.js';
import { StackMergeService } from '../src/resources/pull-requests/stack-merge.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

// The owner's own record of its outcome, so a test can fail it; settlement writes through the module's own binding, untouched.
vi.mock('../src/lib/pull-requests/settle-merge-request.js', async (actual) => {
  const module =
    await actual<
      typeof import('../src/lib/pull-requests/settle-merge-request.js')
    >();
  return { ...module, finishMergeRequest: vi.fn(module.finishMergeRequest) };
});

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };

const LEGACY =
  'Stacked pull requests must be merged with PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async';
const INTERRUPTED = 'The merge was interrupted; try again.';
const LOCK_CONNECTIONS = 2;

/** `merge-async` over a stack `main ← a ← b`: #1 a→main, #2 b→a. */
describe.skipIf(!hasBackends)('merge-async', { timeout: 60_000 }, () => {
  let app: INestApplication;
  let origin: string;
  let db: Database;
  let pool: Pool;
  let work: string;
  let owner: Account;
  const stamp = Date.now();
  let repos = 0;

  const api = () => request(app.getHttpServer());
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=E2E',
        '-c',
        'user.email=e2e@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: work, encoding: 'utf8' },
    ).trim();
  const url = (repo: string) =>
    `${origin.replace('://', `://${owner.username}:${owner.key}@`)}/${owner.username}/${repo}.git`;
  // The server runs in this process, so anything that talks to it must not block the event loop.
  const remote = (
    verb: 'push' | 'fetch',
    repo: string,
    ...refspecs: string[]
  ) =>
    promisify(execFile)('git', [verb, '-q', '-f', url(repo), ...refspecs], {
      cwd: work,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  const pulls = (repo: string, suffix = '') =>
    `/api/repositories/${owner.username}/${repo}/pulls${suffix}`;
  const rest = (repo: string, suffix: string) =>
    `/api/v3/repos/${owner.username}/${repo}/pulls${suffix}`;
  const pull = async (repo: string, number: number) =>
    (
      await api()
        .get(pulls(repo, `/${number}`))
        .expect(200)
    ).body;
  const mainTip = async (repo: string) => {
    await remote('fetch', repo, `main:refs/remotes/${repo}/main`);
    return git('rev-parse', `refs/remotes/${repo}/main`);
  };
  /** A repository with #1 a→main and #2 b→a stacked as stack #3, the next number after them. */
  const stacked = async () => {
    const repo = `async${++repos}`;
    await api()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: repo, visibility: 'public' })
      .expect(201);
    await remote('push', repo, 'main', 'a', 'b');
    for (const [head, base] of [
      ['a', 'main'],
      ['b', 'a'],
    ])
      await api()
        .post(pulls(repo))
        .set('cookie', owner.cookie)
        .send({ title: `Land ${head}`, head, base })
        .expect(201);
    await api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks`)
      .set('authorization', `token ${owner.key}`)
      .send({ pull_requests: [1, 2] })
      .expect(201);
    return repo;
  };
  const submit = (repo: string, number: number, body: object = {}) =>
    api()
      .put(rest(repo, `/${number}/merge-async`))
      .set('authorization', `token ${owner.key}`)
      .send({ merge_method: 'squash', merge_action: 'default', ...body });
  const poll = (repo: string, number: number, uuid: string) =>
    api()
      .get(rest(repo, `/${number}/merge-async/${uuid}`))
      .set('authorization', `token ${owner.key}`);
  const settled = async (repo: string, number: number, uuid: string) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const { body } = await poll(repo, number, uuid).expect(200);
      if (body.status !== 'pending') return body;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`merge ${uuid} is still pending`);
  };
  /** Holds every mergeGroup until the returned release is called, or the test ends, however it ends. */
  const holdMerge = () => {
    const service = app.get(StackMergeService);
    const original = service.mergeGroup.bind(service);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spy = vi
      .spyOn(service, 'mergeGroup')
      .mockImplementation(async (...args) => {
        await gate;
        return original(...args);
      });
    const letGo = () => {
      release();
      spy.mockRestore();
    };
    onTestFinished(letGo);
    return letGo;
  };
  const pendingRow = async (repo: string, number: number) => {
    const { id } = await pull(repo, number);
    const [row] = await db
      .insert(schema.pullRequestMergeRequest)
      .values({
        pullRequestId: id,
        requesterId: owner.userId,
        mergeMethod: 'merge',
        mergeAction: 'default',
        expectedHeadSha: git('rev-parse', number === 1 ? 'a' : 'b'),
      })
      .returning({ id: schema.pullRequestMergeRequest.id });
    return row!.id;
  };
  const statusOf = async (id: string) =>
    (
      await db
        .select({
          status: schema.pullRequestMergeRequest.status,
          message: schema.pullRequestMergeRequest.message,
        })
        .from(schema.pullRequestMergeRequest)
        .where(eq(schema.pullRequestMergeRequest.id, id))
    )[0];

  beforeAll(async () => {
    ({ app, origin } = await startApp({
      MERGE_LOCK_CONNECTIONS: String(LOCK_CONNECTIONS),
    }));
    db = app.get<Database>(DATABASE);
    pool = app.get<{ pool: Pool }>(DATABASE_CONNECTION).pool;
    owner = {
      ...(await signUp(app, `mergeasync${stamp}`)),
      username: `mergeasync${stamp}`,
    };

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-merge-async-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(work, 'one.txt'), 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    git('checkout', '-q', '-b', 'a');
    writeFileSync(path.join(work, 'a.txt'), 'a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'a');
    git('checkout', '-q', '-b', 'b');
    writeFileSync(path.join(work, 'b.txt'), 'b\n');
    git('add', '.');
    git('commit', '-q', '-m', 'b');
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('accepts a merge, polls it to merged, and answers 200 once merged', async () => {
    const repo = await stacked();

    const { body } = await submit(repo, 2).expect(202);
    expect(body.status).toBe('pending');
    expect(body.details).toMatchObject({
      merge_method: 'squash',
      merge_action: 'default',
      expected_head_sha: git('rev-parse', 'b'),
      bypass_rules: false,
    });
    expect(body.details.uuid).toEqual(expect.any(String));

    const result = await settled(repo, 2, body.details.uuid);
    expect(result.status).toBe('merged');
    expect(result.details.sha).toBe(await mainTip(repo));
    expect((await pull(repo, 1)).state).toBe('merged');

    const again = await submit(repo, 2).expect(200);
    expect(again.body).toMatchObject({
      status: 'merged',
      details: { sha: result.details.sha },
    });
  });

  it('refuses a merge queue with 422, a draft below with 400 and a head the caller did not see with 409', async () => {
    const repo = await stacked();

    await submit(repo, 2, { merge_action: 'merge_queue' }).expect(422);
    await submit(repo, 2, { sha: 'deadbeef'.repeat(5) }).expect(409);

    await db
      .update(schema.pullRequest)
      .set({ draft: true })
      .where(eq(schema.pullRequest.id, (await pull(repo, 1)).id));
    const { body } = await submit(repo, 2).expect(400);
    expect(body.message).toBe(
      'Pull request #1 is a draft; mark it ready for review before merging',
    );
  });

  it('refuses with 400 an upper request not rebased onto the amended one below', async () => {
    const repo = await stacked();
    git('checkout', '-q', '-B', 'amended', 'main');
    writeFileSync(path.join(work, 'a.txt'), 'amended a\n');
    git('add', '.');
    git('commit', '-q', '-m', 'amended a');
    await remote('push', repo, 'amended:a');
    const before = await mainTip(repo);

    const { body } = await submit(repo, 2).expect(400);

    expect(body.message).toBe(
      'Pull request #2 is not based on the head of #1; rebase the stack',
    );
    expect(await mainTip(repo)).toBe(before);
  });

  it('answers 409 while a merge of the request or its stack is pending', async () => {
    const repo = await stacked();
    const release = holdMerge();

    const { body } = await submit(repo, 2).expect(202);
    // More refusals than the owners' pool holds: each must hand its connection back.
    for (let attempt = 0; attempt <= LOCK_CONNECTIONS; attempt++) {
      await submit(repo, 2).expect(409);
      await submit(repo, 1).expect(409);
    }
    expect(
      (await poll(repo, 2, body.details.uuid).expect(200)).body.status,
    ).toBe('pending');

    release();
    expect((await settled(repo, 2, body.details.uuid)).status).toBe('merged');
  });

  it('answers 409 while a merge of an unstacked request is pending', async () => {
    const repo = await stacked();
    await api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks/3/unstack`)
      .set('authorization', `token ${owner.key}`)
      .expect(204);
    const release = holdMerge();

    const { body } = await submit(repo, 1).expect(202);
    await submit(repo, 1).expect(409);

    release();
    expect((await settled(repo, 1, body.details.uuid)).status).toBe('merged');
  });

  it('refuses a merge at once when every owner connection is taken, and still answers polls', async () => {
    const release = holdMerge();
    const running = [];
    for (let merge = 0; merge < LOCK_CONNECTIONS; merge++) {
      const repo = await stacked();
      running.push({
        repo,
        uuid: (await submit(repo, 2).expect(202)).body.details.uuid,
      });
    }
    const extra = await stacked();

    let started = Date.now();
    const busy = await submit(extra, 2).expect(503);
    expect(busy.body.message).toBe(
      'Too many merges are running; try again shortly',
    );
    expect(Date.now() - started).toBeLessThan(1000);
    started = Date.now();
    expect(
      (await poll(running[0]!.repo, 2, running[0]!.uuid).expect(200)).body
        .status,
    ).toBe('pending');
    expect(Date.now() - started).toBeLessThan(1000);

    release();
    for (const { repo, uuid } of running)
      expect((await settled(repo, 2, uuid)).status).toBe('merged');
    await submit(extra, 2).expect(202);
  });

  it('answers 503 when the last owner connection is taken while the merge waits for it', async () => {
    const repo = await stacked();
    const locks = app.get<Pool>(MERGE_LOCK_POOL);
    // What the pool answers once connectionTimeoutMillis passes with every connection checked out.
    const spy = vi
      .spyOn(locks, 'connect')
      .mockRejectedValueOnce(
        new Error('timeout exceeded when trying to connect') as never,
      );
    try {
      const { body } = await submit(repo, 2).expect(503);
      expect(body.message).toBe(
        'Too many merges are running; try again shortly',
      );
    } finally {
      spy.mockRestore();
    }
    expect((await pull(repo, 2)).state).toBe('open');
  });

  it('settles an orphan in the way instead of refusing the merge', async () => {
    const repo = await stacked();
    const orphan = await pendingRow(repo, 1);

    const { body } = await submit(repo, 2).expect(202);
    expect(await statusOf(orphan)).toEqual({
      status: 'failed',
      message: INTERRUPTED,
    });
    expect((await settled(repo, 2, body.details.uuid)).status).toBe('merged');
  });

  it('settles an orphan in the way on the connection the merge request already holds', async () => {
    const repo = await stacked();
    const orphan = await pendingRow(repo, 1);
    // Every main-pool connection but one is taken, so a settle needing a second one would hang.
    const held = [];
    while (pool.totalCount - pool.idleCount < pool.options.max! - 1)
      held.push(await pool.connect());
    let uuid: string;
    try {
      uuid = (await submit(repo, 2).timeout(5000).expect(202)).body.details
        .uuid;
    } finally {
      for (const client of held) client.release();
    }
    expect(await statusOf(orphan)).toEqual({
      status: 'failed',
      message: INTERRUPTED,
    });
    expect((await settled(repo, 2, uuid)).status).toBe('merged');
  });

  it('leaves a merge it could not record pending, for settlement to record', async () => {
    const repo = await stacked();
    vi.mocked(finishMergeRequest).mockRejectedValueOnce(
      new Error('connection lost'),
    );
    try {
      const { body } = await submit(repo, 2).expect(202);
      const result = await settled(repo, 2, body.details.uuid);
      expect(result).toEqual({
        status: 'merged',
        details: {
          message: 'Pull Request successfully merged',
          sha: await mainTip(repo),
        },
      });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('fails the merge when the group changed after it was accepted, leaving main where it was', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const release = holdMerge();

    const { body } = await submit(repo, 2).expect(202);
    await db
      .update(schema.pullRequest)
      .set({ draft: true })
      .where(eq(schema.pullRequest.id, (await pull(repo, 1)).id));
    release();

    const result = await settled(repo, 2, body.details.uuid);
    expect(result).toEqual({
      status: 'failed',
      details: {
        message:
          'Pull request #1 is a draft; mark it ready for review before merging',
      },
    });
    expect(await mainTip(repo)).toBe(before);
  });

  it('merges over rules the requester may bypass only with bypass_rules', async () => {
    const repo = await stacked();
    await api()
      .post(`/api/repositories/${owner.username}/${repo}/rulesets`)
      .set('cookie', owner.cookie)
      .send({
        name: 'one approval',
        target: 'branch',
        enforcement: 'active',
        include: ['main'],
        exclude: [],
        bypassActors: [
          { actorType: 'RepositoryRole', role: 'admin', bypassMode: 'always' },
        ],
        rules: [
          {
            type: 'pull_request',
            parameters: {
              required_approving_review_count: 1,
              dismiss_stale_reviews_on_push: false,
              require_code_owner_review: false,
              require_last_push_approval: false,
              required_review_thread_resolution: false,
              allowed_merge_methods: ['merge', 'squash', 'rebase'],
            },
          },
        ],
      })
      .expect(201);
    const before = await mainTip(repo);

    const asked = await submit(repo, 2).expect(202);
    const refused = await settled(repo, 2, asked.body.details.uuid);
    expect(refused.status).toBe('failed');
    expect(refused.details.message).toMatch(
      /^Repository rule violations found, which you can bypass by merging with bypassRules/,
    );
    expect(await mainTip(repo)).toBe(before);

    const bypassing = await submit(repo, 2, { bypass_rules: true }).expect(202);
    expect(bypassing.body.details.bypass_rules).toBe(true);
    const merged = await settled(repo, 2, bypassing.body.details.uuid);
    expect(merged.status).toBe('merged');
    expect(merged.details.sha).toBe(await mainTip(repo));
  });

  it('settles a pending merge whose owner is gone, and leaves one whose owner holds its lock', async () => {
    const repo = await stacked();
    const merges = app.get(MergeRequestsService);

    const orphan = await pendingRow(repo, 1);
    await merges.settleOrphans();
    expect(await statusOf(orphan)).toEqual({
      status: 'failed',
      message: INTERRUPTED,
    });

    const owned = await pendingRow(repo, 2);
    const client = await pool.connect();
    try {
      await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        owned,
      ]);
      await merges.settleOrphans();
      expect((await statusOf(owned))!.status).toBe('pending');
      expect((await poll(repo, 2, owned).expect(200)).body.status).toBe(
        'pending',
      );
      await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [
        owned,
      ]);
    } finally {
      client.release();
    }
    expect((await poll(repo, 2, owned).expect(200)).body).toEqual({
      status: 'failed',
      details: { message: INTERRUPTED },
    });
  });

  it('settles an orphan whose request merged as merged, with its merge commit', async () => {
    const repo = await stacked();
    const row = await pendingRow(repo, 2);
    await api()
      .post(pulls(repo, '/2/merge'))
      .set('cookie', owner.cookie)
      .send({})
      .expect(201);

    await app.get(MergeRequestsService).settleOrphans();
    expect((await poll(repo, 2, row).expect(200)).body).toEqual({
      status: 'merged',
      details: {
        message: 'Pull Request successfully merged',
        sha: await mainTip(repo),
      },
    });
  });

  it('refuses the legacy REST and GraphQL merges of a stacked request, and merges the group from Ghost', async () => {
    const repo = await stacked();

    const legacy = await api()
      .put(rest(repo, '/2/merge'))
      .set('authorization', `token ${owner.key}`)
      .send({})
      .expect(405);
    expect(legacy.body.message).toBe(LEGACY);

    const node = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `{ repository(owner: "${owner.username}", name: "${repo}") { pullRequest(number: 2) { id } } }`,
      })
      .expect(200);
    const graphql = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `mutation($id: ID!) { mergePullRequest(input: { pullRequestId: $id }) { pullRequest { state } } }`,
        variables: { id: node.body.data.repository.pullRequest.id },
      })
      .expect(200);
    expect(graphql.body.errors[0].message).toBe(LEGACY);

    await api()
      .post(pulls(repo, '/2/merge'))
      .set('cookie', owner.cookie)
      .send({})
      .expect(201);
    expect((await pull(repo, 1)).state).toBe('merged');
    expect((await pull(repo, 2)).state).toBe('merged');
  });

  it('answers 404 for a merge it does not know', async () => {
    const repo = await stacked();
    await poll(repo, 2, randomUUID()).expect(404);
    await poll(repo, 2, 'not-a-uuid').expect(404);
    const { body } = await submit(repo, 2).expect(202);
    await poll(repo, 1, body.details.uuid).expect(404);
    await settled(repo, 2, body.details.uuid);
  });

  it('settles a pending merge a poll finds long after its owner went, rather than losing it', async () => {
    const repo = await stacked();
    const orphan = await pendingRow(repo, 1);
    await db
      .update(schema.pullRequestMergeRequest)
      .set({ updatedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) })
      .where(eq(schema.pullRequestMergeRequest.id, orphan));

    expect((await poll(repo, 1, orphan).expect(200)).body).toEqual({
      status: 'failed',
      details: { message: INTERRUPTED },
    });
  });

  it('answers 409 when the request joined a stack after its group was read', async () => {
    const repo = await stacked();
    await api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks/3/unstack`)
      .set('authorization', `token ${owner.key}`)
      .expect(204);
    const service = app.get(StackMergeService);
    const group = service.group.bind(service);
    const spy = vi.spyOn(service, 'group').mockImplementationOnce(async (p) => {
      const read = await group(p);
      await api()
        .post(`/api/v3/repos/${owner.username}/${repo}/stacks`)
        .set('authorization', `token ${owner.key}`)
        .send({ pull_requests: [1, 2] })
        .expect(201);
      return read;
    });
    try {
      const { body } = await submit(repo, 2).expect(409);
      expect(body.message).toBe(
        'The stack changed while the merge was being built; try again',
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('records a merge whose lock connection dropped as interrupted, landing nothing and staying up', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const locks = app.get<Pool>(MERGE_LOCK_POOL);
    const connect = locks.connect.bind(locks);
    let held!: PoolClient & { processID: number };
    const spy = vi
      .spyOn(locks, 'connect')
      .mockImplementationOnce(
        async () => (held = (await connect()) as typeof held),
      );
    const release = holdMerge();
    try {
      const { body } = await submit(repo, 2).expect(202);
      // With a timeout it waits for the backend to end, so the lock is gone before the merge checks it.
      const { rows } = await db.execute<{ terminated: boolean }>(
        sql`select pg_terminate_backend(${held.processID}, 5000) as terminated`,
      );
      expect(rows[0]!.terminated).toBe(true);
      release();

      expect(await settled(repo, 2, body.details.uuid)).toEqual({
        status: 'failed',
        details: { message: INTERRUPTED },
      });
    } finally {
      spy.mockRestore();
    }
    expect(await mainTip(repo)).toBe(before);
    expect((await pull(repo, 2)).state).toBe('open');
  });
});
