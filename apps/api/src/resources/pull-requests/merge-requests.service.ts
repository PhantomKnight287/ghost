import { randomUUID } from 'node:crypto';

import { type Database, type Pool, type PoolClient, schema } from '@ghost/db';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, eq, gt, inArray, lt, ne, or } from 'drizzle-orm';

import { DATABASE, MERGE_LOCK_POOL } from '../../database/database.module.js';
import { pgErrorCode } from '../../lib/db/pg-error-code.js';
import { errorMessage } from '../../lib/error-message.js';
import {
  PullRequestDraftError,
  PullRequestHeadMovedError,
  PullRequestNotOpenError,
} from '../../lib/pull-requests/pull-requests.errors.js';
import {
  finishMergeRequest,
  settleMergeRequest,
} from '../../lib/pull-requests/settle-merge-request.js';
import {
  MergeAlreadyRequestedError,
  MergeInterruptedError,
  MergesBusyError,
  MergeNotReadyError,
  MergeQueueUnavailableError,
  MergeRequestNotFoundError,
  StackChangedError,
  StackNotRebasedError,
} from '../../lib/pull-requests/stacks.errors.js';
import type { MergeMethod } from './dto/pull-request-changes.dto.js';
import {
  PullRequestsService,
  type PullRequestRef,
} from './pull-requests.service.js';
import { StackMergeService } from './stack-merge.service.js';
import { StacksService } from './stacks.service.js';

export type MergeAction = 'default' | 'direct_merge' | 'merge_queue';

/** GitHub's merge-async answer, snake_case because the route returns it as is. */
export type MergeResult =
  | {
      status: 'pending';
      details: {
        message: string;
        uuid: string;
        merge_method: MergeMethod;
        merge_action: string;
        expected_head_sha: string;
        bypass_rules: boolean;
      };
    }
  | { status: 'merged'; details: { message: string; sha: string } }
  | { status: 'failed'; details: { message: string } };

type MergeRequestRow = typeof schema.pullRequestMergeRequest.$inferSelect;

type MergeParams = PullRequestRef & {
  requesterId: string;
  method?: MergeMethod;
  title?: string;
  message?: string;
  bypassRules?: boolean;
};

const KEPT_MS = 24 * 60 * 60 * 1000;
const UNIQUE_VIOLATION = '23505';
const PENDING = 'The merge is in progress';
const MERGED = 'Pull Request successfully merged';
// What pg-pool rejects connect with once connectionTimeoutMillis passes with every connection checked out.
const POOL_TIMEOUT = 'timeout exceeded when trying to connect';

/** Merges run in the background, each owned by the instance holding a session advisory lock on its id; a pending row whose lock is free has lost its owner and is settled from its request's state. */
@Injectable()
export class MergeRequestsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MergeRequestsService.name);
  private readonly ownerLost = (error: Error) =>
    this.logger.warn(
      `A connection holding a merge's lock failed: ${errorMessage(error)}`,
    );

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MERGE_LOCK_POOL) private readonly locks: Pool,
    private readonly pullRequests: PullRequestsService,
    private readonly stacks: StacksService,
    private readonly stackMerge: StackMergeService,
  ) {}

  async onApplicationBootstrap() {
    await this.settleOrphans().catch((error: unknown) =>
      this.logger.warn(
        `Settling orphaned merges failed: ${errorMessage(error)}`,
      ),
    );
  }

  async submit(
    p: MergeParams & { action: MergeAction; sha?: string },
  ): Promise<{ accepted: boolean; result: MergeResult }> {
    if (p.action === 'merge_queue') throw new MergeQueueUnavailableError();
    const { pullRequest } = await this.pullRequests.load({
      ...p,
      operation: 'write',
    });
    if (pullRequest.state === 'merged')
      return {
        accepted: false,
        result: {
          status: 'merged',
          details: { message: MERGED, sha: pullRequest.mergeCommitSha! },
        },
      };
    const { stackId, members } = await this.stackMerge
      .group(p)
      .catch((error: unknown) => {
        if (
          error instanceof PullRequestNotOpenError ||
          error instanceof PullRequestDraftError ||
          error instanceof StackNotRebasedError
        )
          throw new MergeNotReadyError(error);
        throw error;
      });
    const expectedHeadSha = members.at(-1)!.headSha;
    if (p.sha && p.sha !== expectedHeadSha)
      throw new PullRequestHeadMovedError();

    // Owned before the row exists, so a poll can never find it pending with its lock free.
    const id = randomUUID();
    const client = await this.claim(id);
    let row: MergeRequestRow;
    try {
      row = await this.db.transaction(async (tx) => {
        // The stack's lock orders this against unstack and against a merge asked for on another entry.
        if (stackId) await this.stacks.lock(tx, stackId);
        // Stacking locks the request's row, so its stack holds still from here; one it joined or left since the group was read is another group.
        await tx
          .select({ id: schema.pullRequest.id })
          .from(schema.pullRequest)
          .where(eq(schema.pullRequest.id, pullRequest.id))
          .for('share');
        // A statement of its own: one that waited on the row lock would still read membership from before the stack committed.
        const [joined] = await tx
          .select({ stackId: schema.pullRequestStackEntry.stackId })
          .from(schema.pullRequestStackEntry)
          .where(
            eq(schema.pullRequestStackEntry.pullRequestId, pullRequest.id),
          );
        if ((joined?.stackId ?? null) !== stackId)
          throw new StackChangedError();
        const pending = await tx
          .select({ id: schema.pullRequestMergeRequest.id })
          .from(schema.pullRequestMergeRequest)
          .where(
            and(
              eq(schema.pullRequestMergeRequest.status, 'pending'),
              or(
                eq(
                  schema.pullRequestMergeRequest.pullRequestId,
                  pullRequest.id,
                ),
                stackId
                  ? inArray(
                      schema.pullRequestMergeRequest.pullRequestId,
                      tx
                        .select({
                          id: schema.pullRequestStackEntry.pullRequestId,
                        })
                        .from(schema.pullRequestStackEntry)
                        .where(
                          eq(schema.pullRequestStackEntry.stackId, stackId),
                        ),
                    )
                  : undefined,
              ),
            ),
          );
        // A row whose owner is gone no longer stands in the way.
        for (const { id: other } of pending)
          if (!(await settleMergeRequest(tx, other)))
            throw new MergeAlreadyRequestedError();
        await tx
          .delete(schema.pullRequestMergeRequest)
          .where(
            and(
              ne(schema.pullRequestMergeRequest.status, 'pending'),
              lt(
                schema.pullRequestMergeRequest.updatedAt,
                new Date(Date.now() - KEPT_MS),
              ),
            ),
          );
        const [inserted] = await tx
          .insert(schema.pullRequestMergeRequest)
          .values({
            id,
            pullRequestId: pullRequest.id,
            stackId,
            requesterId: p.requesterId,
            mergeMethod: p.method ?? 'merge',
            mergeAction: p.action,
            expectedHeadSha,
            bypassRules: p.bypassRules ?? false,
          })
          .returning();
        return inserted!;
      });
    } catch (error) {
      await this.letGo(client, id);
      if (pgErrorCode(error) === UNIQUE_VIOLATION)
        throw new MergeAlreadyRequestedError();
      throw error;
    }

    void this.run(client, row, p);
    return { accepted: true, result: this.result(row) };
  }

  async read(p: PullRequestRef & { uuid: string }): Promise<MergeResult> {
    const { pullRequest } = await this.pullRequests.load({
      ...p,
      operation: 'write',
    });
    const find = async () => {
      const [row] = await this.db
        .select()
        .from(schema.pullRequestMergeRequest)
        .where(
          and(
            eq(schema.pullRequestMergeRequest.id, p.uuid),
            eq(schema.pullRequestMergeRequest.pullRequestId, pullRequest.id),
            // A pending row is kept whatever its age, so a poll can still settle it once its owner is gone.
            or(
              eq(schema.pullRequestMergeRequest.status, 'pending'),
              gt(
                schema.pullRequestMergeRequest.updatedAt,
                new Date(Date.now() - KEPT_MS),
              ),
            ),
          ),
        );
      if (!row) throw new MergeRequestNotFoundError();
      return row;
    };
    const row = await find();
    if (row.status !== 'pending') return this.result(row);
    await this.db.transaction((tx) => settleMergeRequest(tx, row.id));
    return this.result(await find());
  }

  async settleOrphans() {
    const pending = await this.db
      .select({ id: schema.pullRequestMergeRequest.id })
      .from(schema.pullRequestMergeRequest)
      .where(eq(schema.pullRequestMergeRequest.status, 'pending'));
    for (const { id } of pending)
      await this.db.transaction((tx) => settleMergeRequest(tx, id));
  }

  /** GitHub's synchronous merges, which never merge a stack's group: those go through merge-async. */
  mergeLegacy(
    p: Omit<
      Parameters<StackMergeService['mergeGroup']>[0],
      'compat' | 'assertOwner' | 'admittedStackId'
    >,
  ) {
    return this.stackMerge.mergeGroup({ ...p, compat: true });
  }

  /** The merge's settings come from its stored row; only the commit text, which the row does not keep, comes from the request. */
  private async run(
    client: PoolClient,
    row: MergeRequestRow,
    p: Pick<MergeParams, 'username' | 'repo' | 'number' | 'title' | 'message'>,
  ) {
    try {
      const outcome = await this.stackMerge
        .mergeGroup({
          username: p.username,
          repo: p.repo,
          number: p.number,
          title: p.title,
          message: p.message,
          requesterId: row.requesterId,
          method: row.mergeMethod as MergeMethod,
          expectedHeadSha: row.expectedHeadSha,
          bypassRules: row.bypassRules,
          admittedStackId: row.stackId,
          // Asked on the owner's own connection: a lock someone else holds says nothing of whether this one still does, and a session lock outlives nothing but its session.
          assertOwner: async () => {
            const held = await client
              .query<{ held: boolean }>(
                "select exists (select 1 from pg_locks, hashtextextended($1, 0) as key where locktype = 'advisory' and pid = pg_backend_pid() and granted and objsubid = 1 and classid::bigint = (key >> 32) & 4294967295 and objid::bigint = key & 4294967295) as held",
                [row.id],
              )
              .then(
                ({ rows }) => rows[0]!.held,
                () => false,
              );
            if (!held) throw new MergeInterruptedError();
          },
        })
        .then(
          ({ mergeCommitSha }) => ({
            status: 'merged' as const,
            sha: mergeCommitSha,
          }),
          (error: unknown) => {
            this.logger.warn(`Merge ${row.id} failed: ${errorMessage(error)}`);
            return { status: 'failed' as const, message: errorMessage(error) };
          },
        );
      // Left pending when this write fails: once the lock is let go, settlement records what the request shows.
      await finishMergeRequest(this.db, row.id, outcome).catch(
        (error: unknown) =>
          this.logger.error(
            `Merge ${row.id} could not be recorded as ${outcome.status}: ${errorMessage(error)}`,
          ),
      );
    } finally {
      await this.letGo(client, row.id);
    }
  }

  /** A connection holding a new merge's lock for as long as it stays checked out. Refused at once when every owner's connection is taken, rather than queueing the request behind running merges. */
  private async claim(id: string) {
    if (this.locks.totalCount - this.locks.idleCount >= this.locks.options.max!)
      throw new MergesBusyError();
    const client = await this.locks.connect().catch((error: unknown) => {
      // The last connection went to a merge that raced this one past the check above.
      if (errorMessage(error) === POOL_TIMEOUT) throw new MergesBusyError();
      throw error;
    });
    // pg-pool stops listening for a checked-out client's errors, and an unheard one would end the process; the merge itself notices the lost lock through assertOwner.
    client.on('error', this.ownerLost);
    try {
      // A fresh uuid is held by no one else, so this never waits.
      await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [
        id,
      ]);
      return client;
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  /** A connection whose unlock failed is closed rather than pooled, which drops the lock with the session. */
  private async letGo(client: PoolClient, id: string) {
    try {
      await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [
        id,
      ]);
      // Only a pooled connection lets go of the listener; a closed one may still report its end.
      client.removeListener('error', this.ownerLost);
      client.release();
    } catch (error) {
      client.release(true);
      this.logger.warn(`Unlocking merge ${id} failed: ${errorMessage(error)}`);
    }
  }

  private result(row: MergeRequestRow): MergeResult {
    if (row.status === 'merged')
      return { status: 'merged', details: { message: MERGED, sha: row.sha! } };
    if (row.status === 'failed')
      return { status: 'failed', details: { message: row.message! } };
    return {
      status: 'pending',
      details: {
        message: PENDING,
        uuid: row.id,
        merge_method: row.mergeMethod as MergeMethod,
        merge_action: row.mergeAction,
        expected_head_sha: row.expectedHeadSha,
        bypass_rules: row.bypassRules,
      },
    };
  }
}
