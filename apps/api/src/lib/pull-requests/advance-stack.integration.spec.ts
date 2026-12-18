import path from 'node:path';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Executor } from '../db/executor.js';
import { advanceStack } from './advance-stack.js';
import { closePullRequest, RETARGETED } from './close-pull-request.js';

const CONNECTION = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../../../packages/db/drizzle',
);
const OWNER = 'user_advance_stack';

type Seed = {
  head: string;
  base: string;
  state?: 'open' | 'closed' | 'merged';
};

// Needs a throwaway Postgres; the suite is skipped without one.
describe.skipIf(!CONNECTION)('advanceStack', () => {
  let db: Database;
  let pool: Pool;
  let repositoryId: string;
  let issues = 0;

  /** A request per seed, numbered from 1 in order. */
  const pulls = async (seeds: Seed[]) => {
    const ids: string[] = [];
    for (const { head, base, state = 'open' } of seeds) {
      const [issue] = await db
        .insert(schema.issue)
        .values({
          repositoryId,
          number: ++issues,
          title: head,
          isPullRequest: true,
          authorId: OWNER,
          state: state === 'open' ? 'open' : 'closed',
        })
        .returning();
      const [pull] = await db
        .insert(schema.pullRequest)
        .values({
          issueId: issue!.id,
          baseRepositoryId: repositoryId,
          baseRef: base,
          headRepositoryId: repositoryId,
          headRef: head,
          headSha: 'aaaa',
          state,
        })
        .returning();
      ids.push(pull!.id);
    }
    return ids;
  };
  /** The seeds as one stack on `main`, bottom first. */
  const stacked = async (seeds: Seed[]) => {
    const ids = await pulls(seeds);
    const [stack] = await db
      .insert(schema.pullRequestStack)
      .values({ repositoryId, number: 1, baseRef: 'main' })
      .returning();
    await db.insert(schema.pullRequestStackEntry).values(
      ids.map((pullRequestId, index) => ({
        stackId: stack!.id,
        pullRequestId,
        position: index + 1,
      })),
    );
    return { ids, stackId: stack!.id };
  };
  /** Branches the stack base is gone from; every other branch stands. */
  let gone = new Set<string>();
  const branchTip = async (_repositoryId: string, branch: string) =>
    gone.has(branch) ? null : 'tip';
  const advance = (pullRequestId: string, landedOn = 'main') =>
    db.transaction((tx) =>
      advanceStack(tx, { pullRequestId, landedOn, branchTip }),
    );
  const issueOf = async (id: string) =>
    (
      await db
        .select({ issueId: schema.pullRequest.issueId })
        .from(schema.pullRequest)
        .where(eq(schema.pullRequest.id, id))
    )[0]!.issueId;
  /** Runs `during` while a transaction holds what `take` locked, passing it that transaction's backend; the transaction lets go even when `during` fails. */
  const whileHolding = async (
    take: (tx: Executor) => Promise<unknown>,
    during: (holder: number) => Promise<void>,
  ) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let taken!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (taken = resolve));
    const done = db.transaction(async (tx) => {
      await take(tx);
      const { rows } = await tx.execute<{ pid: number }>(
        sql`select pg_backend_pid() as pid`,
      );
      taken(rows[0]!.pid);
      await held;
    });
    try {
      // `done` settles first only when `take` failed, and then rejects.
      await during(await Promise.race([pid, done.then(() => -1)]));
    } finally {
      release();
      await done;
    }
  };
  /** Waits until a backend waits on `holder`'s locks, failing when none ever does. Only backends waiting on a lock are asked for their blockers, which takes the lock manager each time. */
  const blockedBy = async (holder: number) => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const { rows } = await db.execute<{ waiting: number }>(
        sql`with waiting as materialized (select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock') select count(*)::int as waiting from waiting where ${holder} = any(pg_blocking_pids(waiting.pid))`,
      );
      if (rows[0]!.waiting > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Nothing waited on backend ${holder}`);
  };
  const merging = {
    state: 'merged',
    mergeCommitSha: 'bbbb',
    closedBaseSha: 'cccc',
    headSha: 'aaaa',
  } as const;
  const baseOf = async (id: string) =>
    (
      await db
        .select({ baseRef: schema.pullRequest.baseRef })
        .from(schema.pullRequest)
        .where(eq(schema.pullRequest.id, id))
    )[0]!.baseRef;

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION }));
    await migrate(db, { migrationsFolder: MIGRATIONS });
    await db.delete(schema.user).where(eq(schema.user.id, OWNER));
    await db.insert(schema.user).values({
      id: OWNER,
      name: 'Owner',
      email: 'advance-stack@example.com',
      username: 'advance-stack-owner',
    });
  });

  beforeEach(async () => {
    await db
      .delete(schema.repository)
      .where(eq(schema.repository.ownerId, OWNER));
    const [repository] = await db
      .insert(schema.repository)
      .values({ name: 'stack', slug: 'stack', ownerId: OWNER })
      .returning();
    repositoryId = repository!.id;
    issues = 0;
    gone = new Set();
  });

  afterAll(async () => {
    await db?.delete(schema.user).where(eq(schema.user.id, OWNER));
    await pool?.end();
  });

  it('retargets the next request, recording the change as Ghost and telling webhooks', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[0]!)).toBe(ids[1]);
    expect(await baseOf(ids[1]!)).toBe('main');
    expect(await baseOf(ids[2]!)).toBe('b');
    const [next] = await db
      .select({ issueId: schema.pullRequest.issueId })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, ids[1]!));
    expect(
      await db
        .select({
          actorId: schema.issueEvent.actorId,
          details: schema.issueEvent.details,
        })
        .from(schema.issueEvent)
        .where(
          and(
            eq(schema.issueEvent.issueId, next!.issueId),
            eq(schema.issueEvent.type, 'base_ref_changed'),
          ),
        ),
    ).toEqual([{ actorId: null, details: { from: 'a', to: 'main' } }]);
    const edited = await db
      .select({ actorId: schema.outboxEvent.actorId })
      .from(schema.outboxEvent)
      .where(
        and(
          eq(schema.outboxEvent.type, 'issue.edited'),
          eq(schema.outboxEvent.repositoryId, repositoryId),
          sql`${schema.outboxEvent.payload}->>'issueId' = ${next!.issueId}`,
        ),
      );
    expect(edited).toEqual([{ actorId: null }]);
  });

  it('skips merged entries to reach the next unmerged one', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a', state: 'merged' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[0]!)).toBe(ids[2]);
    expect(await baseOf(ids[2]!)).toBe('main');
  });

  it('leaves a closed next entry alone', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a', state: 'closed' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[0]!)).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
    expect(await baseOf(ids[2]!)).toBe('b');
  });

  it('leaves the next entry alone when another open request already compares the stack base with its head', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a' },
    ]);
    await pulls([{ head: 'b', base: 'main' }]);

    expect(await advance(ids[0]!)).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });

  it('records nothing when the next entry already targets the stack base', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'main' },
    ]);

    expect(await advance(ids[0]!)).toBeNull();
    expect(
      await db
        .select({ id: schema.issueEvent.id })
        .from(schema.issueEvent)
        .innerJoin(schema.issue, eq(schema.issue.id, schema.issueEvent.issueId))
        .where(
          and(
            eq(schema.issueEvent.type, 'base_ref_changed'),
            eq(schema.issue.repositoryId, repositoryId),
          ),
        ),
    ).toEqual([]);
  });

  it('does nothing for a request whose stack was dissolved', async () => {
    const { ids, stackId } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a' },
    ]);
    await db
      .delete(schema.pullRequestStack)
      .where(eq(schema.pullRequestStack.id, stackId));

    expect(await advance(ids[0]!)).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });

  it('does nothing while an entry below is unmerged', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main' },
      // as if retargeted by hand onto the stack base before the bottom merged
      { head: 'b', base: 'main', state: 'merged' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[1]!)).toBeNull();
    expect(await baseOf(ids[2]!)).toBe('b');
  });

  it('does nothing for a request folded into the one below', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main' },
      { head: 'b', base: 'a', state: 'merged' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[1]!, 'a')).toBeNull();
    expect(await baseOf(ids[2]!)).toBe('b');
  });

  it('advances from where the merge landed, not the base the request still names', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      // reopened after the bottom merged, so never retargeted
      { head: 'b', base: 'a', state: 'merged' },
      { head: 'c', base: 'b' },
    ]);

    expect(await advance(ids[1]!)).toBe(ids[2]);
    expect(await baseOf(ids[2]!)).toBe('main');
  });

  it('never retargets a request onto its own head', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'main', base: 'a' },
    ]);

    expect(await advance(ids[0]!)).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });

  it('does nothing for a request an unstack took out while it waited for the stack', async () => {
    const { ids, stackId } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a' },
    ]);
    let advanced!: Promise<string | null>;
    await whileHolding(
      async (tx) => {
        await tx
          .select({ id: schema.pullRequestStack.id })
          .from(schema.pullRequestStack)
          .where(eq(schema.pullRequestStack.id, stackId))
          .for('update');
        await tx
          .delete(schema.pullRequestStackEntry)
          .where(eq(schema.pullRequestStackEntry.stackId, stackId));
      },
      async (unstack) => {
        advanced = advance(ids[0]!);
        // released only once the advance is waiting on the stack lock
        await blockedBy(unstack);
      },
    );

    expect(await advanced).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });

  it('closes a stacked request only once it holds the stack, before its issue row, as a merge of the stack does', async () => {
    const { ids, stackId } = await stacked([
      { head: 'a', base: 'main' },
      { head: 'b', base: 'a' },
    ]);
    const issueId = await issueOf(ids[1]!);
    let closing!: Promise<unknown>;
    await whileHolding(
      (tx) =>
        tx
          .select({ id: schema.pullRequestStack.id })
          .from(schema.pullRequestStack)
          .where(eq(schema.pullRequestStack.id, stackId))
          .for('update'),
      async (merge) => {
        closing = db.transaction((tx) =>
          closePullRequest(tx, {
            issueId,
            actorId: null,
            branchTip,
            closing: null,
            baseRef: 'a',
          }),
        );
        await blockedBy(merge);
        // The issue row is free while the close waits on the stack, so a merge holding the stack can still take it.
        const [issue] = await db.transaction((tx) =>
          tx
            .select({ state: schema.issue.state })
            .from(schema.issue)
            .where(eq(schema.issue.id, issueId))
            .for('update', { noWait: true }),
        );
        expect(issue!.state).toBe('open');
      },
    );

    expect(await closing).not.toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });

  it('sees a stack that was committed around the request while its close waited, and advances it', async () => {
    const [a, b] = await pulls([
      { head: 'a', base: 'main' },
      { head: 'b', base: 'a' },
    ]);
    const issueId = await issueOf(a!);
    // Each attempt opens one savepoint: a second means the close let go of its rows and started over, now taking the stack first.
    let attempts = 0;
    let closing!: ReturnType<typeof closePullRequest>;
    // Stacking locks the requests' rows, as StacksService.create does.
    await whileHolding(
      async (tx) => {
        await tx
          .select({ id: schema.pullRequest.id })
          .from(schema.pullRequest)
          .where(eq(schema.pullRequest.id, a!))
          .for('update');
        const [stack] = await tx
          .insert(schema.pullRequestStack)
          .values({ repositoryId, number: 1, baseRef: 'main' })
          .returning();
        await tx.insert(schema.pullRequestStackEntry).values([
          { stackId: stack!.id, pullRequestId: a!, position: 1 },
          { stackId: stack!.id, pullRequestId: b!, position: 2 },
        ]);
      },
      async (stacking) => {
        closing = db.transaction((tx) =>
          closePullRequest(
            Object.assign(Object.create(tx) as typeof tx, {
              transaction: ((...args: Parameters<typeof tx.transaction>) => {
                attempts++;
                return tx.transaction(...args);
              }) as typeof tx.transaction,
            }),
            {
              issueId,
              actorId: null,
              branchTip,
              closing: merging,
              baseRef: 'main',
              onBase: true,
            },
          ),
        );
        await blockedBy(stacking);
      },
    );

    expect(await closing).toMatchObject({ retargeted: b });
    expect(attempts).toBe(2);
    expect(await baseOf(b!)).toBe('main');
  });

  it('leaves open a request retargeted since a close on its old base was worked out', async () => {
    const [a] = await pulls([{ head: 'a', base: 'release' }]);

    const closed = await db.transaction(async (tx) =>
      closePullRequest(tx, {
        issueId: await issueOf(a!),
        actorId: null,
        branchTip,
        closing: merging,
        baseRef: 'main',
        onBase: true,
      }),
    );

    expect(closed).toBeNull();
    const [pull] = await db
      .select({ state: schema.pullRequest.state })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, a!));
    expect(pull!.state).toBe('open');
  });

  it('answers RETARGETED for a request retargeted since its close was worked out, so the caller can work it out again', async () => {
    const [a] = await pulls([{ head: 'a', base: 'release' }]);

    const closed = await db.transaction(async (tx) =>
      closePullRequest(tx, {
        issueId: await issueOf(a!),
        actorId: null,
        branchTip,
        closing: merging,
        baseRef: 'main',
      }),
    );

    expect(closed).toBe(RETARGETED);
    const [pull] = await db
      .select({ state: schema.pullRequest.state })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, a!));
    expect(pull!.state).toBe('open');
  });

  it('leaves open a request moved off the deleted base, though no range was worked out for its close', async () => {
    const [a] = await pulls([{ head: 'a', base: 'main' }]);

    const closed = await db.transaction(async (tx) =>
      closePullRequest(tx, {
        issueId: await issueOf(a!),
        actorId: null,
        branchTip,
        closing: null,
        baseRef: 'gone',
        onBase: true,
      }),
    );

    expect(closed).toBeNull();
    const [pull] = await db
      .select({ state: schema.pullRequest.state })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, a!));
    expect(pull!.state).toBe('open');
  });

  it('leaves the next request alone while the stack base is gone, for the deletion to close', async () => {
    const { ids } = await stacked([
      { head: 'a', base: 'main', state: 'merged' },
      { head: 'b', base: 'a' },
    ]);
    gone.add('main');

    expect(await advance(ids[0]!)).toBeNull();
    expect(await baseOf(ids[1]!)).toBe('a');
  });
});
