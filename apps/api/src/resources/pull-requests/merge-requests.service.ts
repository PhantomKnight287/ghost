import { randomUUID } from 'node:crypto';

import { type Database, type Pool, type PoolClient, schema } from '@ghost/db';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { and, eq, gt, inArray, lt, ne } from 'drizzle-orm';

import { DATABASE, MERGE_LOCK_POOL } from '../../database/database.module.js';
import { errorMessage } from '../../lib/error-message.js';
import {
  PullRequestDraftError,
  PullRequestHeadMovedError,
  PullRequestNotOpenError,
} from '../../lib/pull-requests/pull-requests.errors.js';
import {
  MergeAlreadyRequestedError,
  MergeNotReadyError,
  MergeQueueUnavailableError,
  MergeRequestNotFoundError,
  StackedLegacyMergeError,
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
const INTERRUPTED = 'The merge was interrupted; try again.';

/** Merges run in the background, each owned by the instance holding a session advisory lock on its id; a pending row whose lock is free has lost its owner and is settled from its request's state. */
@Injectable()
export class MergeRequestsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MergeRequestsService.name);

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
          error instanceof PullRequestDraftError
        )
          throw new MergeNotReadyError(error);
        throw error;
      });
    const expectedHeadSha = members.at(-1)!.headSha;
    if (p.sha && p.sha !== expectedHeadSha)
      throw new PullRequestHeadMovedError();

    // Owned before the row exists, so a poll can never find it pending with its lock free.
    const id = randomUUID();
    const client = (await this.claim(id))!;
    let row: MergeRequestRow;
    try {
      row = await this.db.transaction(async (tx) => {
        if (stackId) {
          // The stack's lock orders this against unstack and against a merge asked for on another entry.
          await this.stacks.lock(tx, stackId);
          const [pending] = await tx
            .select({ id: schema.pullRequestMergeRequest.id })
            .from(schema.pullRequestMergeRequest)
            .where(
              and(
                eq(schema.pullRequestMergeRequest.status, 'pending'),
                inArray(
                  schema.pullRequestMergeRequest.pullRequestId,
                  tx
                    .select({ id: schema.pullRequestStackEntry.pullRequestId })
                    .from(schema.pullRequestStackEntry)
                    .where(eq(schema.pullRequestStackEntry.stackId, stackId)),
                ),
              ),
            )
            .limit(1);
          if (pending) throw new MergeAlreadyRequestedError();
        }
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
      const failed = error as { code?: string; cause?: { code?: string } };
      if ((failed.code ?? failed.cause?.code) === UNIQUE_VIOLATION)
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
            gt(
              schema.pullRequestMergeRequest.updatedAt,
              new Date(Date.now() - KEPT_MS),
            ),
          ),
        );
      if (!row) throw new MergeRequestNotFoundError();
      return row;
    };
    const row = await find();
    if (row.status !== 'pending') return this.result(row);
    await this.settle(row.id);
    return this.result(await find());
  }

  async settleOrphans() {
    const pending = await this.db
      .select({ id: schema.pullRequestMergeRequest.id })
      .from(schema.pullRequestMergeRequest)
      .where(eq(schema.pullRequestMergeRequest.status, 'pending'));
    for (const { id } of pending) await this.settle(id);
  }

  /** GitHub's synchronous merges, which never merge a stack's group: those go through merge-async. */
  async mergeLegacy(
    p: Omit<Parameters<StackMergeService['mergeGroup']>[0], 'compat'>,
  ) {
    const { pullRequest } = await this.pullRequests.load({
      ...p,
      operation: 'write',
    });
    if ((await this.stacks.stackOf([pullRequest.id])).has(pullRequest.id))
      throw new StackedLegacyMergeError();
    return this.stackMerge.mergeGroup({ ...p, compat: true });
  }

  private async run(client: PoolClient, row: MergeRequestRow, p: MergeParams) {
    try {
      const { mergeCommitSha } = await this.stackMerge.mergeGroup({
        ...p,
        expectedHeadSha: row.expectedHeadSha,
        bypassRules: row.bypassRules,
      });
      await this.finish(row.id, { status: 'merged', sha: mergeCommitSha });
    } catch (error) {
      this.logger.warn(`Merge ${row.id} failed: ${errorMessage(error)}`);
      await this.finish(row.id, {
        status: 'failed',
        message: errorMessage(error),
      }).catch((failed: unknown) =>
        this.logger.error(
          `Merge ${row.id} could not be marked failed: ${errorMessage(failed)}`,
        ),
      );
    } finally {
      await this.letGo(client, row.id);
    }
  }

  /** Settles a pending row if its owner is gone, from whether its request merged; a row still owned is left alone. */
  private async settle(id: string) {
    const client = await this.claim(id);
    if (!client) return;
    try {
      const [target] = await this.db
        .select({
          state: schema.pullRequest.state,
          mergeCommitSha: schema.pullRequest.mergeCommitSha,
        })
        .from(schema.pullRequestMergeRequest)
        .innerJoin(
          schema.pullRequest,
          eq(
            schema.pullRequest.id,
            schema.pullRequestMergeRequest.pullRequestId,
          ),
        )
        .where(eq(schema.pullRequestMergeRequest.id, id));
      await this.finish(
        id,
        target!.state === 'merged'
          ? { status: 'merged', sha: target!.mergeCommitSha! }
          : { status: 'failed', message: INTERRUPTED },
      );
    } finally {
      await this.letGo(client, id);
    }
  }

  /** Only a pending row moves: an owner that finished between a settler's read and its lock has already written the answer. */
  private finish(
    id: string,
    outcome:
      { status: 'merged'; sha: string } | { status: 'failed'; message: string },
  ) {
    return this.db
      .update(schema.pullRequestMergeRequest)
      .set({ ...outcome, updatedAt: new Date() })
      .where(
        and(
          eq(schema.pullRequestMergeRequest.id, id),
          eq(schema.pullRequestMergeRequest.status, 'pending'),
        ),
      );
  }

  /** A connection holding the merge's lock for as long as it stays checked out, or null when another session owns the merge. */
  private async claim(id: string) {
    const client = await this.locks.connect();
    try {
      const { rows } = await client.query<{ locked: boolean }>(
        'select pg_try_advisory_lock(hashtextextended($1, 0)) as locked',
        [id],
      );
      if (rows[0]!.locked) return client;
      client.release();
      return null;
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
