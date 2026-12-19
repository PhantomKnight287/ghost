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
import { MergeInterruptedError } from '../src/lib/pull-requests/stacks.errors.js';
import { StackMergeService } from '../src/resources/pull-requests/stack-merge.service.js';
import { PullRequestsModule } from '../src/resources/pull-requests/pull-requests.module.js';
import { PullRequestsService } from '../src/resources/pull-requests/pull-requests.service.js';
import { StacksService } from '../src/resources/pull-requests/stacks.service.js';
import { IssueReferencesService } from '../src/services/issues/issue-references.service.js';
import { PullRefsService } from '../src/services/git/pull-refs/pull-refs.service.js';
import { MergeBuilderService } from '../src/services/pull-requests/merge-builder.service.js';
import { WalStoreService } from '../src/services/git/wal/wal-store.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };

const LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
const lines = (edits: Record<number, string>) =>
  `${LINES.map((line, i) => edits[i] ?? line).join('\n')}\n`;

/** Stacks `main ← a ← b ← c` merged as one push: #1 edits the first line of one.txt, #2 adds two.txt and edits its last line, #3 adds three.txt. */
describe.skipIf(!hasBackends)('merging a stack', { timeout: 60_000 }, () => {
  let app: INestApplication;
  let origin: string;
  let db: Database;
  let work: string;
  let owner: Account;
  let reviewer: Account;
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
  const commitOn = (
    branch: string,
    from: string,
    files: Record<string, string>,
  ) => {
    git('checkout', '-q', '-B', branch, from);
    for (const [file, text] of Object.entries(files))
      writeFileSync(path.join(work, file), text);
    git('add', '-A');
    git('commit', '-q', '-m', `${branch}: ${Object.keys(files).join(', ')}`);
    return git('rev-parse', 'HEAD');
  };
  const pulls = (repo: string, suffix = '') =>
    `/api/repositories/${owner.username}/${repo}/pulls${suffix}`;
  const open = (repo: string, head: string, base: string) =>
    api()
      .post(pulls(repo))
      .set('cookie', owner.cookie)
      .send({ title: `Land ${head}`, head, base })
      .expect(201);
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
  const repositoryId = async (repo: string) => {
    const [row] = await db
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .where(
        and(
          eq(schema.repository.ownerId, owner.userId),
          eq(schema.repository.slug, repo),
        ),
      );
    return row!.id;
  };
  /** The base log's entries that are not pull ref writes, the ones a merge or a push adds. */
  const pushEntries = async (repo: string) => {
    const id = await repositoryId(repo);
    const index = await app.get(WalStoreService).readIndex(id);
    // One statement, one snapshot: a write moving from pending to completed between two reads would be missed by both.
    const pullRefWrites = new Set(
      (
        await db
          .select({
            id: sql<string>`substr(${schema.pullRequestRefWrite.id}, ${'prw_'.length + 1})`,
          })
          .from(schema.pullRequestRefWrite)
          .innerJoin(
            schema.pullRequest,
            eq(schema.pullRequest.id, schema.pullRequestRefWrite.pullRequestId),
          )
          .where(eq(schema.pullRequest.baseRepositoryId, id))
          .unionAll(
            db
              .select({ id: schema.pullRequestRefWritePending.id })
              .from(schema.pullRequestRefWritePending),
          )
      ).map((row) => row.id),
    );
    return index!.index.layers.filter(({ ulid }) => !pullRefWrites.has(ulid))
      .length;
  };
  const repository = async () => {
    const name = `tower${++repos}`;
    await api()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name, visibility: 'public' })
      .expect(201);
    await remote('push', name, 'main', 'a', 'b', 'c');
    return name;
  };
  /** A repository with #1 a→main, #2 b→a and #3 c→b stacked. */
  const stacked = async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    await open(repo, 'b', 'a');
    await open(repo, 'c', 'b');
    await api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks`)
      .set('authorization', `token ${owner.key}`)
      .send({ pull_requests: [1, 2, 3] })
      .expect(201);
    return repo;
  };
  const mergeGroup = (repo: string, number: number, extra: object = {}) =>
    app.get(StackMergeService).mergeGroup({
      username: owner.username,
      repo,
      number,
      requesterId: owner.userId,
      ...extra,
    });
  const states = async (repo: string) =>
    Promise.all([1, 2, 3].map(async (n) => (await pull(repo, n)).state));

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    db = app.get<Database>(DATABASE);
    owner = {
      ...(await signUp(app, `stackmerge${stamp}`)),
      username: `stackmerge${stamp}`,
    };
    reviewer = {
      ...(await signUp(app, `stackreview${stamp}`)),
      username: `stackreview${stamp}`,
    };

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-stack-merge-'));
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(work, 'one.txt'), lines({}));
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    commitOn('a', 'main', { 'one.txt': lines({ 0: 'one by a' }) });
    commitOn('b', 'a', {
      'two.txt': 'two\n',
      'one.txt': lines({ 0: 'one by a', 9: 'ten by b' }),
    });
    commitOn('c', 'b', { 'three.txt': 'three\n' });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  describe.each(['merge', 'squash', 'rebase'] as const)('by %s', (method) => {
    it('merges #3 with everything below it in one push, as merging each in turn would', async () => {
      const repo = await stacked();
      const before = await mainTip(repo);
      const entries = await pushEntries(repo);

      const { mergeCommitSha } = await mergeGroup(repo, 3, { method });

      const tip = await mainTip(repo);
      expect(tip).toBe(mergeCommitSha);
      expect(await pushEntries(repo)).toBe(entries + 1);
      // merge lands each head and a merge commit for it; squash and rebase one commit each
      expect(git('rev-list', '--count', `${before}..${tip}`)).toBe(
        method === 'merge' ? '6' : '3',
      );
      const merged = await Promise.all([1, 2, 3].map((n) => pull(repo, n)));
      expect(merged.map((p) => p.state)).toEqual([
        'merged',
        'merged',
        'merged',
      ]);
      expect(new Set(merged.map((p) => p.mergeCommitSha)).size).toBe(3);
      expect(merged[2].mergeCommitSha).toBe(tip);

      const twin = await repository();
      for (const [number, head] of [
        [1, 'a'],
        [2, 'b'],
        [3, 'c'],
      ] as const) {
        await open(twin, head, 'main');
        await api()
          .post(pulls(twin, `/${number}/merge`))
          .set('cookie', owner.cookie)
          .send({ method })
          .expect(201);
      }
      expect(git('rev-parse', `${tip}^{tree}`)).toBe(
        git('rev-parse', `${await mainTip(twin)}^{tree}`),
      );

      const files = async (number: number) =>
        (
          await api()
            .get(pulls(repo, `/${number}/files`))
            .expect(200)
        ).body;
      const second = await files(2);
      expect(second.from).toBe(git('rev-parse', 'a'));
      expect(
        second.files.map((file: { path: string; additions: number }) => [
          file.path,
          file.additions,
        ]),
      ).toEqual([
        ['one.txt', 1],
        ['two.txt', 1],
      ]);
      expect(
        (await files(3)).files.map((file: { path: string }) => file.path),
      ).toEqual(['three.txt']);
    });
  });

  it('merges #1 and #2 for #2, retargets #3 to main, and merges #3 on its own after', async () => {
    const repo = await stacked();

    await mergeGroup(repo, 2, { method: 'squash' });

    expect(await states(repo)).toEqual(['merged', 'merged', 'open']);
    const third = await pull(repo, 3);
    expect(third.base.ref).toBe('main');

    const { mergeCommitSha } = await mergeGroup(repo, 3, { method: 'squash' });
    expect(await mainTip(repo)).toBe(mergeCommitSha);
    expect(git('ls-tree', '--name-only', mergeCommitSha).split('\n')).toEqual([
      'one.txt',
      'three.txt',
      'two.txt',
    ]);
  });

  it('refuses an upper request not rebased onto the amended one below, leaving main where it was', async () => {
    const repo = await stacked();
    commitOn('amended', 'main', {
      'one.txt': lines({ 0: 'one by amended a' }),
    });
    await remote('push', repo, 'amended:a');
    const before = await mainTip(repo);

    const { body } = await api()
      .post(pulls(repo, '/2/merge'))
      .set('cookie', owner.cookie)
      .send({ method: 'merge' })
      .expect(422);

    expect(body.message).toBe(
      'Pull request #2 is not based on the head of #1; rebase the stack',
    );
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  describe.each(['squash', 'rebase'] as const)(
    'after #1 merged alone by squash, by %s',
    (method) => {
      it('lands only what #2 and #3 add', async () => {
        const repo = await stacked();
        await mergeGroup(repo, 1, { method: 'squash' });
        const before = await mainTip(repo);

        const { mergeCommitSha } = await mergeGroup(repo, 3, { method });

        expect(await mainTip(repo)).toBe(mergeCommitSha);
        expect(git('rev-list', '--count', `${before}..${mergeCommitSha}`)).toBe(
          '2',
        );
        expect(
          git('show', '-s', '--format=%B', `${mergeCommitSha}~1`),
        ).not.toContain('a: one.txt');
        expect(git('show', `${mergeCommitSha}:one.txt`)).toBe(
          lines({ 0: 'one by a', 9: 'ten by b' }).trim(),
        );
        const second = (await api().get(pulls(repo, '/2/files')).expect(200))
          .body;
        expect(second.from).toBe(git('rev-parse', 'a'));
        expect(second.files.map((file: { path: string }) => file.path)).toEqual(
          ['one.txt', 'two.txt'],
        );
      });
    },
  );

  it.each(['squash', 'rebase'] as const)(
    'by %s, reads a request that merged the base in after the one below merged from that base, leaving out the commits below',
    async (method) => {
      const repo = await stacked();
      await mergeGroup(repo, 1, { method: 'squash' });
      const before = await mainTip(repo);
      commitOn('ahead', before, { 'ahead.txt': 'ahead\n' });
      await remote('push', repo, 'ahead:main');
      git('checkout', '-q', '-B', 'caught-up', 'b');
      git('merge', '-q', '--no-edit', 'ahead');
      await remote('push', repo, 'caught-up:b');

      const { mergeCommitSha } = await mergeGroup(repo, 2, { method });

      expect(await mainTip(repo)).toBe(mergeCommitSha);
      // The rebase drops the merge of main, so each method lands one commit on top of ahead.
      expect(git('rev-list', '--count', `ahead..${mergeCommitSha}`)).toBe('1');
      const message = git('show', '-s', '--format=%B', mergeCommitSha);
      expect(message).toContain('b: two.txt, one.txt');
      expect(message).not.toContain('a: one.txt');
      expect(message).not.toContain('ahead: ahead.txt');
      expect(message).not.toContain('Land a (#1)');
      const second = (await api().get(pulls(repo, '/2/files')).expect(200))
        .body;
      expect(second.files.map((file: { path: string }) => file.path)).toEqual([
        'one.txt',
        'two.txt',
      ]);
    },
  );

  it('refuses the whole group, naming the request, when a ruleset refuses one of them', async () => {
    const repo = await stacked();
    await api()
      .put(
        `/api/repositories/${owner.username}/${repo}/collaborators/${reviewer.username}`,
      )
      .set('cookie', owner.cookie)
      .send({ role: 'write' })
      .expect(200);
    const invitation = (
      await api()
        .get('/api/invitations')
        .set('cookie', reviewer.cookie)
        .expect(200)
    ).body.invitations[0];
    await api()
      .post(`/api/invitations/${invitation.id}/accept`)
      .set('cookie', reviewer.cookie)
      .expect(204);
    await api()
      .post(`/api/repositories/${owner.username}/${repo}/rulesets`)
      .set('cookie', owner.cookie)
      .send({
        name: 'one approval',
        target: 'branch',
        enforcement: 'active',
        include: ['main'],
        exclude: [],
        bypassActors: [],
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
    await api()
      .post(pulls(repo, '/1/reviews'))
      .set('cookie', reviewer.cookie)
      .send({ state: 'approved' })
      .expect(201);
    const before = await mainTip(repo);

    await expect(mergeGroup(repo, 3, { method: 'squash' })).rejects.toThrow(
      /Repository rule violations found for pull request #2/,
    );

    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  describe('under strict status checks', () => {
    const strictChecks = async (repo: string) => {
      await api()
        .post(`/api/repositories/${owner.username}/${repo}/rulesets`)
        .set('cookie', owner.cookie)
        .send({
          name: 'strict build',
          target: 'branch',
          enforcement: 'active',
          include: ['main'],
          exclude: [],
          bypassActors: [],
          rules: [
            {
              type: 'required_status_checks',
              parameters: {
                required_status_checks: [{ context: 'build' }],
                strict_required_status_checks_policy: true,
              },
            },
          ],
        })
        .expect(201);
      for (const branch of ['a', 'b'])
        await api()
          .post(
            `/api/repositories/${owner.username}/${repo}/statuses/${git('rev-parse', branch)}`,
          )
          .set('cookie', owner.cookie)
          .send({ state: 'success', context: 'build' })
          .expect(201);
    };

    it('takes an upper request whose head holds the one below as up to date', async () => {
      const repo = await stacked();
      await strictChecks(repo);

      const { mergeCommitSha } = await mergeGroup(repo, 2, {
        method: 'squash',
      });

      expect(await mainTip(repo)).toBe(mergeCommitSha);
      expect(await states(repo)).toEqual(['merged', 'merged', 'open']);
    });

    it('refuses the group when its bottom request is behind the stack base', async () => {
      const repo = await stacked();
      // The base moves before the rule exists: the rule would refuse that push too.
      commitOn('ahead', 'main', { 'ahead.txt': 'ahead\n' });
      await remote('push', repo, 'ahead:main');
      await strictChecks(repo);
      const before = await mainTip(repo);

      await expect(mergeGroup(repo, 2, { method: 'squash' })).rejects.toThrow(
        /Repository rule violations found for pull request #1/,
      );

      expect(await states(repo)).toEqual(['open', 'open', 'open']);
      expect(await mainTip(repo)).toBe(before);
    });
  });

  it('refuses a lone request that joined a stack while its merge was built', async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    await open(repo, 'b', 'a');
    const builder = app.select(PullRequestsModule).get(MergeBuilderService);
    const pack = builder.pack.bind(builder);
    const spy = vi
      .spyOn(builder, 'pack')
      .mockImplementationOnce(async (directory, merges) => {
        await app.get(StacksService).create({
          repositoryId: await repositoryId(repo),
          actorId: owner.userId,
          numbers: [1, 2],
        });
        return pack(directory, merges);
      });
    try {
      await expect(mergeGroup(repo, 1)).rejects.toThrow(
        'The stack changed while the merge was being built; try again',
      );
    } finally {
      spy.mockRestore();
    }
    expect((await pull(repo, 1)).state).toBe('open');
  });

  it('refuses the group when the stack lost one of its requests while the merge was built', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const stacks = app.get(StacksService);
    const lock = stacks.lock.bind(stacks);
    const second = (await pull(repo, 2)).id;
    const spy = vi
      .spyOn(stacks, 'lock')
      .mockImplementationOnce(async (tx, stackId) => {
        await db
          .delete(schema.pullRequestStackEntry)
          .where(eq(schema.pullRequestStackEntry.pullRequestId, second));
        return lock(tx, stackId);
      });
    try {
      await expect(mergeGroup(repo, 3)).rejects.toThrow(
        'The stack changed while the merge was being built; try again',
      );
    } finally {
      spy.mockRestore();
    }
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('refuses the group when the stack moved to another base while the merge was built', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const stacks = app.get(StacksService);
    const lock = stacks.lock.bind(stacks);
    const spy = vi
      .spyOn(stacks, 'lock')
      .mockImplementationOnce(async (tx, stackId) => {
        // As a deletion of the base retargets it, with the old branch restored at the tip the merge was judged on.
        await db
          .update(schema.pullRequestStack)
          .set({ baseRef: 'elsewhere' })
          .where(eq(schema.pullRequestStack.id, stackId));
        return lock(tx, stackId);
      });
    try {
      await expect(mergeGroup(repo, 3)).rejects.toThrow(
        'The stack changed while the merge was being built; try again',
      );
    } finally {
      spy.mockRestore();
    }
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('refuses the group when a head moves between building and committing', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const stacks = app.get(StacksService);
    const lock = stacks.lock.bind(stacks);
    const spy = vi
      .spyOn(stacks, 'lock')
      .mockImplementationOnce(async (tx, stackId) => {
        commitOn('moved', 'a', { 'moved.txt': 'moved\n' });
        await remote('push', repo, 'moved:a');
        return lock(tx, stackId);
      });
    try {
      await expect(mergeGroup(repo, 3, { method: 'merge' })).rejects.toThrow(
        'The head branch of pull request #1 was modified. Review and try the merge again.',
      );
    } finally {
      spy.mockRestore();
    }

    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('names a request below that cannot merge, and refuses a head the caller did not see', async () => {
    const repo = await stacked();
    const id = async (number: number) => (await pull(repo, number)).id;

    await expect(
      mergeGroup(repo, 3, { expectedHeadSha: git('rev-parse', 'b') }),
    ).rejects.toThrow(
      'Head branch was modified. Review and try the merge again.',
    );

    await db
      .update(schema.pullRequest)
      .set({ draft: true })
      .where(eq(schema.pullRequest.id, await id(1)));
    await expect(mergeGroup(repo, 2)).rejects.toThrow(
      'Pull request #1 is a draft; mark it ready for review before merging',
    );

    await db
      .update(schema.pullRequest)
      .set({ draft: false, state: 'closed' })
      .where(eq(schema.pullRequest.id, await id(1)));
    await expect(mergeGroup(repo, 2)).rejects.toThrow(
      'Pull request #1 is closed',
    );
  });

  it('names an upper request that adds nothing to the one below', async () => {
    const repo = await stacked();
    await remote('push', repo, 'a:b');

    await expect(mergeGroup(repo, 3)).rejects.toThrow(
      'The base branch already contains every commit from the head branch of pull request #2',
    );
  });

  it('keeps the merge, and still syncs refs and finishes the push, when recording references fails', async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    const references = vi
      .spyOn(app.get(IssueReferencesService), 'recordCommits')
      .mockRejectedValueOnce(new Error('references unavailable'));
    const synced = vi.spyOn(app.get(PullRefsService), 'syncInBackground');
    const pushed = vi.spyOn(app.get(PullRequestsService), 'afterPush');
    try {
      const { mergeCommitSha } = await mergeGroup(repo, 1);

      expect(references).toHaveBeenCalledOnce();
      expect(await mainTip(repo)).toBe(mergeCommitSha);
      expect((await pull(repo, 1)).state).toBe('merged');
      expect(synced).toHaveBeenCalledWith((await pull(repo, 1)).id);
      expect(pushed).toHaveBeenCalledOnce();
    } finally {
      references.mockRestore();
      synced.mockRestore();
      pushed.mockRestore();
    }
  });

  it('refuses a lone request whose base changed while its merge was built, leaving main where it was', async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    const before = await mainTip(repo);
    const { id } = await pull(repo, 1);
    const builder = app.select(PullRequestsModule).get(MergeBuilderService);
    const pack = builder.pack.bind(builder);
    const spy = vi
      .spyOn(builder, 'pack')
      .mockImplementationOnce(async (directory, merges) => {
        await db
          .update(schema.pullRequest)
          .set({ baseRef: 'c' })
          .where(eq(schema.pullRequest.id, id));
        return pack(directory, merges);
      });
    try {
      await expect(mergeGroup(repo, 1)).rejects.toThrow(
        'Base branch was modified. Review and try the merge again.',
      );
    } finally {
      spy.mockRestore();
    }
    expect((await pull(repo, 1)).state).toBe('open');
    expect(await mainTip(repo)).toBe(before);
  });

  it('refuses a request that merged since it was read open, rather than merging the entries above it', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const { id } = await pull(repo, 1);
    const stacks = app.get(StacksService);
    const get = stacks.get.bind(stacks);
    const spy = vi.spyOn(stacks, 'get').mockImplementationOnce(async (p) => {
      await db
        .update(schema.pullRequest)
        .set({ state: 'merged' })
        .where(eq(schema.pullRequest.id, id));
      return get(p);
    });
    try {
      await expect(mergeGroup(repo, 1)).rejects.toThrow(
        'This pull request is merged',
      );
    } finally {
      spy.mockRestore();
    }
    expect(await states(repo)).toEqual(['merged', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('lands nothing when the caller can no longer stand behind the merge', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);

    await expect(
      mergeGroup(repo, 3, {
        assertOwner: async () => {
          throw new MergeInterruptedError();
        },
      }),
    ).rejects.toThrow('The merge was interrupted; try again.');
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('answers the merge once it has landed, though the bookkeeping after the push fails', async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    const pushed = vi
      .spyOn(app.get(PullRequestsService), 'afterPush')
      .mockRejectedValueOnce(new Error('bookkeeping unavailable'));
    try {
      const { mergeCommitSha } = await mergeGroup(repo, 1);

      expect(pushed).toHaveBeenCalledOnce();
      expect(await mainTip(repo)).toBe(mergeCommitSha);
      expect((await pull(repo, 1)).state).toBe('merged');
    } finally {
      pushed.mockRestore();
    }
  });

  it('refuses a request that left its stack while its group was read, rather than merging what is below it', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);
    const { id } = await pull(repo, 3);
    const stacks = app.get(StacksService);
    const get = stacks.get.bind(stacks);
    const spy = vi.spyOn(stacks, 'get').mockImplementationOnce(async (p) => {
      await db
        .delete(schema.pullRequestStackEntry)
        .where(eq(schema.pullRequestStackEntry.pullRequestId, id));
      return get(p);
    });
    try {
      await expect(mergeGroup(repo, 3)).rejects.toThrow(
        'The stack changed while the merge was being built; try again',
      );
    } finally {
      spy.mockRestore();
    }
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });

  it('refuses a group read from another stack than the merge was accepted for', async () => {
    const repo = await stacked();
    const before = await mainTip(repo);

    await expect(
      mergeGroup(repo, 2, { admittedStackId: null }),
    ).rejects.toThrow(
      'The stack changed while the merge was being built; try again',
    );
    expect(await states(repo)).toEqual(['open', 'open', 'open']);
    expect(await mainTip(repo)).toBe(before);
  });
});
