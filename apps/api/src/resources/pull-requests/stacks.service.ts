import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, exists, inArray, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type { Executor } from '../../lib/db/executor.js';
import { pgErrorCode } from '../../lib/db/pg-error-code.js';
import { publishEvent } from '../../lib/events/events.js';
import { assertNotImporting } from '../../lib/imports/importing.js';
import { settleMergeRequest } from '../../lib/pull-requests/settle-merge-request.js';
import { assertChain, type ChainLink } from '../../lib/pull-requests/stacks.js';
import {
  InvalidStackError,
  StackBusyError,
  StackLockedError,
  StackNotFoundError,
} from '../../lib/pull-requests/stacks.errors.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { PullRequestRangesService } from '../../services/pull-requests/pull-request-ranges.service.js';

export type StackEntry = {
  pullRequestId: string;
  position: number;
  number: number;
  title: string;
  state: 'open' | 'closed';
  merged: boolean;
  mergedAt: Date | null;
  draft: boolean;
  authorId: string;
  authorLogin: string | null;
  baseRef: string;
  headRef: string;
  /** The base branch's tip now; null once the branch is gone. */
  baseSha: string | null;
  /** The head branch's tip while open, else the head the request closed or merged on. */
  headSha: string;
  repositoryId: string;
  issueNodeKey: string;
  numericId: number;
};

export type StackRow = {
  id: string;
  numericId: number;
  number: number;
  baseRef: string;
  createdAt: Date;
  open: boolean;
  entries: StackEntry[];
};

/** A stack as the list reads it, without the base tips it never answers. */
export type StackSummary = Omit<StackRow, 'entries'> & {
  entries: Omit<StackEntry, 'baseSha'>[];
};

const LOCK_NOT_AVAILABLE = '55P03';

/** Pull request stacks: ordered chains of requests in one repository, each based on the head of the one below. */
@Injectable()
export class StacksService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
    private readonly ranges: PullRequestRangesService,
  ) {}

  /** `numbers` from the bottom of the stack to the top. */
  async create({
    repositoryId,
    actorId,
    numbers,
  }: {
    repositoryId: string;
    actorId: string;
    numbers: number[];
  }) {
    await this.access.authorizeById({
      repositoryId,
      requesterId: actorId,
      operation: 'write',
    });
    return this.db.transaction(async (tx) => {
      // A stack takes an issue number, which an import writes as GitHub's.
      await assertNotImporting(tx, repositoryId);
      const links = await this.links(tx, repositoryId, numbers);
      assertChain(links);
      // A stack takes the issue counter's next number, as on GitHub, so issue numbers skip it; bumping it row-locks the repository, so concurrent creates take turns. An API from before 0094 still numbers stacks from last_stack_number during a deploy, so both counters move past whichever is ahead.
      const next = sql`greatest(${schema.repository.lastIssueNumber}, ${schema.repository.lastStackNumber}) + 1`;
      const [{ number }] = await tx
        .update(schema.repository)
        .set({ lastIssueNumber: next, lastStackNumber: next })
        .where(eq(schema.repository.id, repositoryId))
        .returning({ number: schema.repository.lastIssueNumber });
      const [stack] = await tx
        .insert(schema.pullRequestStack)
        .values({
          repositoryId,
          number,
          baseRef: links[0]!.baseRef,
          createdById: actorId,
        })
        .returning({
          id: schema.pullRequestStack.id,
          numericId: schema.pullRequestStack.numericId,
        });
      await this.enter(
        tx,
        { ...stack!, number, baseRef: links[0]!.baseRef, repositoryId },
        links,
        1,
        actorId,
      );
      return (await this.rows([stack!.id], true, tx))[0]!;
    });
  }

  /** `numbers` go on top of the stack, bottom first. */
  async add({
    repositoryId,
    actorId,
    stackNumber,
    numbers,
  }: {
    repositoryId: string;
    actorId: string;
    stackNumber: number;
    numbers: number[];
  }) {
    await this.access.authorizeById({
      repositoryId,
      requesterId: actorId,
      operation: 'write',
    });
    const stack = await this.find(repositoryId, stackNumber);
    return this.db.transaction(async (tx) => {
      const { baseRef } = await this.lock(tx, stack.id);
      const entries = await tx
        .select({
          position: schema.pullRequestStackEntry.position,
          state: schema.pullRequest.state,
          headRef: schema.pullRequest.headRef,
        })
        .from(schema.pullRequestStackEntry)
        .innerJoin(
          schema.pullRequest,
          eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
        )
        .where(eq(schema.pullRequestStackEntry.stackId, stack.id))
        .orderBy(asc(schema.pullRequestStackEntry.position));
      if (entries.every((entry) => entry.state === 'merged'))
        throw new InvalidStackError(
          'Every pull request in this stack is merged',
        );
      const top = entries.at(-1)!;
      const links = await this.links(tx, repositoryId, numbers);
      assertChain(links, { baseRef, topHeadRef: top.headRef });
      await this.enter(
        tx,
        { ...stack, baseRef, repositoryId },
        links,
        top.position + 1,
        actorId,
      );
      return (await this.rows([stack.id], true, tx))[0]!;
    });
  }

  /** Removes every entry that is neither merged nor part of a pending merge; null when none remain and the stack is gone. */
  async unstack({
    repositoryId,
    actorId,
    stackNumber,
  }: {
    repositoryId: string;
    actorId: string;
    stackNumber: number;
  }) {
    await this.access.authorizeById({
      repositoryId,
      requesterId: actorId,
      operation: 'write',
    });
    const stack = await this.find(repositoryId, stackNumber);
    return this.db.transaction(async (tx) => {
      await this.lock(tx, stack.id);
      // A merge whose owner is gone holds no entries: settled first, it no longer reads as pending below.
      const pendingMerges = await tx
        .select({ id: schema.pullRequestMergeRequest.id })
        .from(schema.pullRequestMergeRequest)
        .innerJoin(
          schema.pullRequestStackEntry,
          eq(
            schema.pullRequestStackEntry.pullRequestId,
            schema.pullRequestMergeRequest.pullRequestId,
          ),
        )
        .where(
          and(
            eq(schema.pullRequestStackEntry.stackId, stack.id),
            eq(schema.pullRequestMergeRequest.status, 'pending'),
          ),
        );
      for (const { id } of pendingMerges) await settleMergeRequest(tx, id);
      const entries = await tx
        .select({
          pullRequestId: schema.pullRequestStackEntry.pullRequestId,
          issueId: schema.pullRequest.issueId,
          position: schema.pullRequestStackEntry.position,
          merged: sql<boolean>`${schema.pullRequest.state} = 'merged'`,
          pending: exists(
            tx
              .select({ id: schema.pullRequestMergeRequest.id })
              .from(schema.pullRequestMergeRequest)
              .where(
                and(
                  eq(
                    schema.pullRequestMergeRequest.pullRequestId,
                    schema.pullRequestStackEntry.pullRequestId,
                  ),
                  eq(schema.pullRequestMergeRequest.status, 'pending'),
                ),
              ),
          ).mapWith(Boolean),
        })
        .from(schema.pullRequestStackEntry)
        .innerJoin(
          schema.pullRequest,
          eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
        )
        .where(eq(schema.pullRequestStackEntry.stackId, stack.id));
      // A pending merge takes in every entry below the request it was asked for.
      const merging = Math.max(
        0,
        ...entries.filter((entry) => entry.pending).map((e) => e.position),
      );
      const removed = entries.filter(
        (entry) => !entry.merged && entry.position > merging,
      );
      if (removed.length === 0)
        throw new StackLockedError(
          'Every pull request in this stack is merged or being merged',
        );
      await tx.delete(schema.pullRequestStackEntry).where(
        inArray(
          schema.pullRequestStackEntry.pullRequestId,
          removed.map((entry) => entry.pullRequestId),
        ),
      );
      await tx.insert(schema.issueEvent).values(
        removed.map((entry) => ({
          issueId: entry.issueId,
          actorId,
          type: 'removed_from_stack' as const,
          // GitHub's timeline names the stack by its numeric id, which a dissolved stack no longer has to look up
          details: {
            stackId: stack.id,
            stackNumericId: stack.numericId,
            stackNumber: stack.number,
          },
        })),
      );
      if (removed.length < entries.length)
        return (await this.rows([stack.id], true, tx))[0]!;
      await tx
        .delete(schema.pullRequestStack)
        .where(eq(schema.pullRequestStack.id, stack.id));
      return null;
    });
  }

  async get({
    repositoryId,
    stackNumber,
  }: {
    repositoryId: string;
    stackNumber: number;
  }) {
    const stack = await this.find(repositoryId, stackNumber);
    // Dissolved since it was found.
    const [row] = await this.rows([stack.id]);
    if (!row) throw new StackNotFoundError();
    return row;
  }

  /** A stack by its id, with the repository it is in, for a caller that checks the reader may read that repository. */
  async getById(stackId: string) {
    const [stack] = await this.db
      .select({ repositoryId: schema.pullRequestStack.repositoryId })
      .from(schema.pullRequestStack)
      .where(eq(schema.pullRequestStack.id, stackId));
    const [row] = stack ? await this.rows([stackId], false) : [];
    if (!stack || !row) throw new StackNotFoundError();
    return { ...row, repositoryId: stack.repositoryId };
  }

  /** A page of the repository's stacks by number, or only the one holding `pullRequestNumber`, with how many there are in all. */
  async list({
    repositoryId,
    pullRequestNumber,
    page,
    perPage,
  }: {
    repositoryId: string;
    pullRequestNumber?: number;
    page: number;
    perPage: number;
  }) {
    const where = and(
      eq(schema.pullRequestStack.repositoryId, repositoryId),
      pullRequestNumber === undefined
        ? undefined
        : exists(
            this.db
              .select({ id: schema.pullRequestStackEntry.pullRequestId })
              .from(schema.pullRequestStackEntry)
              .innerJoin(
                schema.pullRequest,
                eq(
                  schema.pullRequest.id,
                  schema.pullRequestStackEntry.pullRequestId,
                ),
              )
              .innerJoin(
                schema.issue,
                eq(schema.issue.id, schema.pullRequest.issueId),
              )
              .where(
                and(
                  eq(
                    schema.pullRequestStackEntry.stackId,
                    schema.pullRequestStack.id,
                  ),
                  eq(schema.issue.number, pullRequestNumber),
                ),
              ),
          ),
    );
    const [stacks, [total]] = await Promise.all([
      this.db
        .select({ id: schema.pullRequestStack.id })
        .from(schema.pullRequestStack)
        .where(where)
        .orderBy(asc(schema.pullRequestStack.number))
        .limit(perPage)
        .offset((page - 1) * perPage),
      this.db
        .select({ total: count() })
        .from(schema.pullRequestStack)
        .where(where),
    ]);
    const summaries: StackSummary[] = await this.rows(
      stacks.map((stack) => stack.id),
      false,
    );
    return { stacks: summaries, total: total?.total ?? 0 };
  }

  /** One query for a page of pull requests; key is pull request id. */
  async stackOf(pullRequestIds: string[]) {
    const rows =
      pullRequestIds.length > 0
        ? await this.db
            .select({
              pullRequestId: schema.pullRequestStackEntry.pullRequestId,
              ghostId: schema.pullRequestStack.id,
              id: schema.pullRequestStack.numericId,
              number: schema.pullRequestStack.number,
              size: sql<number>`(select count(*) from ${schema.pullRequestStackEntry} sibling where sibling.stack_id = ${schema.pullRequestStack.id})`.mapWith(
                Number,
              ),
              position: schema.pullRequestStackEntry.position,
              baseRef: schema.pullRequestStack.baseRef,
            })
            .from(schema.pullRequestStackEntry)
            .innerJoin(
              schema.pullRequestStack,
              eq(
                schema.pullRequestStack.id,
                schema.pullRequestStackEntry.stackId,
              ),
            )
            .where(
              inArray(
                schema.pullRequestStackEntry.pullRequestId,
                pullRequestIds,
              ),
            )
        : [];
    return new Map(
      rows.map(({ pullRequestId, ...stack }) => [pullRequestId, stack]),
    );
  }

  /** Takes the stack row FOR UPDATE NOWAIT inside tx and answers its base as locked, which a deleted base can move; StackBusyError on lock_not_available (SQLSTATE 55P03). */
  async lock(tx: Executor, stackId: string) {
    try {
      const [row] = await tx
        .select({ baseRef: schema.pullRequestStack.baseRef })
        .from(schema.pullRequestStack)
        .where(eq(schema.pullRequestStack.id, stackId))
        .for('update', { noWait: true });
      if (!row) throw new StackNotFoundError();
      return row;
    } catch (error) {
      if (pgErrorCode(error) === LOCK_NOT_AVAILABLE) throw new StackBusyError();
      throw error;
    }
  }

  private async find(repositoryId: string, stackNumber: number) {
    const [stack] = await this.db
      .select({
        id: schema.pullRequestStack.id,
        numericId: schema.pullRequestStack.numericId,
        number: schema.pullRequestStack.number,
        baseRef: schema.pullRequestStack.baseRef,
      })
      .from(schema.pullRequestStack)
      .where(
        and(
          eq(schema.pullRequestStack.repositoryId, repositoryId),
          eq(schema.pullRequestStack.number, stackNumber),
        ),
      );
    if (!stack) throw new StackNotFoundError();
    return stack;
  }

  /** The requests behind `numbers`, in that order, each row locked until the transaction ends so two writers cannot stack one request twice. */
  private async links(tx: Executor, repositoryId: string, numbers: number[]) {
    const wanted = and(
      eq(schema.issue.repositoryId, repositoryId),
      inArray(schema.issue.number, numbers),
    );
    await tx
      .select({ id: schema.pullRequest.id })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(wanted)
      .orderBy(asc(schema.pullRequest.id))
      .for('update', { of: schema.pullRequest });
    // Read after the lock, so a stack another transaction just committed is seen.
    const rows = await tx
      .select({
        id: schema.pullRequest.id,
        issueId: schema.pullRequest.issueId,
        number: schema.issue.number,
        state: schema.pullRequest.state,
        baseRef: schema.pullRequest.baseRef,
        headRef: schema.pullRequest.headRef,
        headRepositoryId: schema.pullRequest.headRepositoryId,
        stacked: exists(
          tx
            .select({ id: schema.pullRequestStackEntry.pullRequestId })
            .from(schema.pullRequestStackEntry)
            .where(
              eq(
                schema.pullRequestStackEntry.pullRequestId,
                schema.pullRequest.id,
              ),
            ),
        ).mapWith(Boolean),
      })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .where(wanted);
    const byNumber = new Map(rows.map((row) => [row.number, row]));
    return numbers.map((number) => {
      const row = byNumber.get(number);
      if (!row)
        throw new InvalidStackError(`Pull request #${number} was not found`);
      return {
        ...row,
        sameRepository: row.headRepositoryId === repositoryId,
      } satisfies ChainLink & { id: string; issueId: string };
    });
  }

  /** Inserts `links` from `position` up and records each joining on its request's timeline. */
  private async enter(
    tx: Executor,
    stack: {
      id: string;
      numericId: number;
      number: number;
      baseRef: string;
      repositoryId: string;
    },
    links: { id: string; issueId: string }[],
    position: number,
    actorId: string,
  ) {
    await tx.insert(schema.pullRequestStackEntry).values(
      links.map((link, index) => ({
        stackId: stack.id,
        pullRequestId: link.id,
        position: position + index,
      })),
    );
    await tx.insert(schema.issueEvent).values(
      links.map((link) => ({
        issueId: link.issueId,
        actorId,
        type: 'added_to_stack' as const,
        // GitHub's timeline names the stack by its numeric id, which a dissolved stack no longer has to look up
        details: {
          stackId: stack.id,
          stackNumericId: stack.numericId,
          stackNumber: stack.number,
        },
      })),
    );
    // Counted once the entries are in, so each joining request's delivery gives the size this call left the stack at.
    const [{ size }] = await tx
      .select({ size: count() })
      .from(schema.pullRequestStackEntry)
      .where(eq(schema.pullRequestStackEntry.stackId, stack.id));
    for (const [index, link] of links.entries())
      await publishEvent(tx, {
        type: 'pull_request.stacked',
        repositoryId: stack.repositoryId,
        actorId,
        payload: {
          issueId: link.issueId,
          stack: {
            number: stack.number,
            baseRef: stack.baseRef,
            size,
            position: position + index,
          },
        },
      });
  }

  /** Stacks by id, in the order given, each with its entries bottom first; without `bases` no base tip is read and `baseSha` is null. A write reads them through its own transaction, so what it answers is what it committed. */
  private async rows(
    stackIds: string[],
    bases = true,
    executor: Executor = this.db,
  ): Promise<StackRow[]> {
    if (stackIds.length === 0) return [];
    const rows = await executor
      .select({
        stack: {
          id: schema.pullRequestStack.id,
          numericId: schema.pullRequestStack.numericId,
          number: schema.pullRequestStack.number,
          baseRef: schema.pullRequestStack.baseRef,
          createdAt: schema.pullRequestStack.createdAt,
        },
        pullRequestId: schema.pullRequestStackEntry.pullRequestId,
        position: schema.pullRequestStackEntry.position,
        number: schema.issue.number,
        title: schema.issue.title,
        pullState: schema.pullRequest.state,
        mergedAt: schema.pullRequest.mergedAt,
        draft: schema.pullRequest.draft,
        authorId: schema.issue.authorId,
        authorLogin: schema.user.username,
        baseRepositoryId: schema.pullRequest.baseRepositoryId,
        baseRef: schema.pullRequest.baseRef,
        headRepositoryId: schema.pullRequest.headRepositoryId,
        headRef: schema.pullRequest.headRef,
        headSha: schema.pullRequest.headSha,
        repositoryId: schema.issue.repositoryId,
        issueNodeKey: schema.issue.id,
        numericId: schema.issue.numericId,
      })
      .from(schema.pullRequestStack)
      .innerJoin(
        schema.pullRequestStackEntry,
        eq(schema.pullRequestStackEntry.stackId, schema.pullRequestStack.id),
      )
      .innerJoin(
        schema.pullRequest,
        eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
      )
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .leftJoin(schema.user, eq(schema.user.id, schema.issue.authorId))
      .where(inArray(schema.pullRequestStack.id, stackIds))
      .orderBy(asc(schema.pullRequestStackEntry.position));
    // Entries sharing a branch share one lookup; inside a transaction the lookups run one after another, sharing its one connection.
    const tips = new Map<string, Promise<string | null>>();
    let queue: Promise<unknown> = Promise.resolve();
    const tip = (repositoryId: string | null, ref: string) => {
      const key = `${repositoryId}\0${ref}`;
      if (!tips.has(key)) {
        const lookup =
          executor === this.db
            ? this.ranges.branchTip(repositoryId, ref)
            : queue.then(() =>
                this.ranges.branchTip(repositoryId, ref, executor),
              );
        queue = lookup.catch(() => undefined);
        tips.set(key, lookup);
      }
      return tips.get(key)!;
    };
    const entries = await Promise.all(
      rows.map(
        async ({
          stack,
          pullState,
          baseRepositoryId,
          headRepositoryId,
          ...entry
        }) => ({
          stackId: stack.id,
          entry: {
            ...entry,
            state:
              pullState === 'open' ? ('open' as const) : ('closed' as const),
            merged: pullState === 'merged',
            baseSha: bases ? await tip(baseRepositoryId, entry.baseRef) : null,
            // The stored head is only refreshed on merge, so an open request reads its branch.
            headSha:
              (pullState === 'open' &&
                (await tip(headRepositoryId, entry.headRef))) ||
              entry.headSha,
          },
        }),
      ),
    );
    return stackIds.flatMap((id) => {
      const stack = rows.find((row) => row.stack.id === id)?.stack;
      if (!stack) return [];
      const own = entries
        .filter((row) => row.stackId === id)
        .map((row) => row.entry);
      return [{ ...stack, open: own.some((e) => !e.merged), entries: own }];
    });
  }
}
