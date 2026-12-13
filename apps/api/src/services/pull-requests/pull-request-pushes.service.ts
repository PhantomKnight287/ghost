import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, or } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { MAX_PUSH_COMMITS, publishEvent } from '../../lib/events/events.js';
import { hasObject, isAncestor } from '../../lib/git/diff/diff.js';
import {
  BRANCH_PREFIX,
  resolveCommit,
} from '../../lib/git/tree/resolve-ref.js';
import { type RefTransition, ZERO_OID } from '../../lib/git/wal/wal.types.js';
import {
  commitsAdded,
  recordCommitEvents,
} from '../../lib/pull-requests/commit-events.js';
import { RepositoryMaterializerService } from '../git/materializer/repository-materializer.service.js';
import { errorMessage } from '../../lib/error-message.js';
import { landingCommit } from '../../lib/git/merge/landing-commit.js';
import { closePullRequest } from '../../lib/pull-requests/close-pull-request.js';
import { PullRequestRangesService } from './pull-request-ranges.service.js';

/** Puts what a push did to open pull requests into their timelines: commits added to a head, and a head brought into its base, which merges the request. Every writer of a branch calls it once the push has landed: git pushes, applied suggestions, and merges into a branch another request is from. */
@Injectable()
export class PullRequestPushesService {
  private readonly logger = new Logger(PullRequestPushesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly materializer: RepositoryMaterializerService,
    private readonly ranges: PullRequestRangesService,
  ) {}

  /** Never rejects: the push it follows has already landed, and a missing timeline entry must not fail it. */
  async recordPush(push: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
  }) {
    await Promise.all([
      this.recordDeletions(push).catch((error: unknown) =>
        this.logger.warn(
          `Pull requests on deleted branches were not closed for ${push.repositoryId}: ${errorMessage(error)}`,
        ),
      ),
      this.recordHeads(push).catch((error: unknown) =>
        this.logger.warn(
          `Pull request commits were not recorded for ${push.repositoryId}: ${errorMessage(error)}`,
        ),
      ),
      this.recordMerges(push).catch((error: unknown) =>
        this.logger.warn(
          `Pull requests merged by a push were not recorded for ${push.repositoryId}: ${errorMessage(error)}`,
        ),
      ),
    ]);
  }

  /** Closes each open request whose head or base branch this push deleted, as GitHub does, read from where the branches stood. A deleted head is recorded on the timeline. A head its base already holds through a merge commit is the merge it really is: Ghost Sync deletes a branch GitHub merged right after pushing the merge. */
  private async recordDeletions({
    repositoryId,
    transitions,
    pushedBy,
  }: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
  }) {
    const deleted = branchDeletions(transitions);
    if (deleted.size === 0) return;

    const affected = await this.db
      .select({
        id: schema.pullRequest.id,
        issueId: schema.pullRequest.issueId,
        baseRepositoryId: schema.pullRequest.baseRepositoryId,
        baseRef: schema.pullRequest.baseRef,
        headRepositoryId: schema.pullRequest.headRepositoryId,
        headRef: schema.pullRequest.headRef,
      })
      .from(schema.pullRequest)
      .where(
        and(
          eq(schema.pullRequest.state, 'open'),
          or(
            and(
              eq(schema.pullRequest.headRepositoryId, repositoryId),
              inArray(schema.pullRequest.headRef, [...deleted.keys()]),
            ),
            and(
              eq(schema.pullRequest.baseRepositoryId, repositoryId),
              inArray(schema.pullRequest.baseRef, [...deleted.keys()]),
            ),
          ),
        ),
      );

    for (const pull of affected) {
      const headDeleted =
        pull.headRepositoryId === repositoryId
          ? deleted.get(pull.headRef)
          : undefined;
      const baseDeleted =
        pull.baseRepositoryId === repositoryId
          ? deleted.get(pull.baseRef)
          : undefined;
      const closing = await this.ranges.atClose(pull, {
        headSha: headDeleted,
        baseSha: baseDeleted,
      });
      await this.db.transaction(async (tx) => {
        if (headDeleted)
          await tx.insert(schema.issueEvent).values({
            issueId: pull.issueId,
            actorId: pushedBy,
            type: 'head_ref_deleted',
            commitSha: headDeleted,
          });
        await closePullRequest(tx, {
          issueId: pull.issueId,
          actorId: pushedBy,
          closing,
        });
      });
    }
  }

  /** Marks merged each open request whose head this push brought into its base, as GitHub does for a merge made outside it. The base just before the push is kept, so the request still reads as the change it was. */
  private async recordMerges({
    repositoryId,
    transitions,
    pushedBy,
  }: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
  }) {
    // a new branch was no request's base before it existed
    const moved = new Map(
      [...branchMoves(transitions)].flatMap(([branch, { before, after }]) =>
        before ? [[branch, { before, after }] as const] : [],
      ),
    );
    if (moved.size === 0) return;

    const candidates = await this.db
      .select({
        id: schema.pullRequest.id,
        issueId: schema.pullRequest.issueId,
        baseRef: schema.pullRequest.baseRef,
        headRepositoryId: schema.pullRequest.headRepositoryId,
        headRef: schema.pullRequest.headRef,
      })
      .from(schema.pullRequest)
      .where(
        and(
          eq(schema.pullRequest.state, 'open'),
          eq(schema.pullRequest.baseRepositoryId, repositoryId),
          inArray(schema.pullRequest.baseRef, [...moved.keys()]),
        ),
      );
    if (candidates.length === 0) return;

    const [repository] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, repositoryId));
    if (!repository) return;
    const baseDirectory = await this.materializer.open(repository);

    for (const pull of candidates) {
      const head = await this.ranges.branchTip(
        pull.headRepositoryId,
        pull.headRef,
      );
      // a head the base cannot read, its pull ref never copied, cannot have landed in it
      if (!head || !(await hasObject(baseDirectory, head))) continue;
      const { before, after } = moved.get(pull.baseRef)!;
      const landing = await landingCommit({
        gitDir: baseDirectory,
        head,
        tip: after,
        since: before,
      });
      if (!landing) continue;

      await this.db.transaction((tx) =>
        closePullRequest(tx, {
          issueId: pull.issueId,
          actorId: pushedBy,
          closing: {
            state: 'merged',
            mergeCommitSha: landing,
            closedBaseSha: before,
            headSha: head,
          },
        }),
      );
    }
  }

  private async recordHeads({
    repositoryId,
    transitions,
    pushedBy,
  }: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
  }) {
    const moved = branchMoves(transitions);
    if (moved.size === 0) return;

    const affected = await this.db
      .select({
        issueId: schema.pullRequest.issueId,
        baseRepositoryId: schema.pullRequest.baseRepositoryId,
        baseRef: schema.pullRequest.baseRef,
        headRef: schema.pullRequest.headRef,
      })
      .from(schema.pullRequest)
      .where(
        and(
          eq(schema.pullRequest.state, 'open'),
          eq(schema.pullRequest.headRepositoryId, repositoryId),
          inArray(schema.pullRequest.headRef, [...moved.keys()]),
        ),
      );
    if (affected.length === 0) return;

    const repositories = await this.db
      .select({
        id: schema.repository.id,
        defaultBranch: schema.repository.defaultBranch,
      })
      .from(schema.repository)
      .where(
        inArray(schema.repository.id, [
          repositoryId,
          ...affected.map((pull) => pull.baseRepositoryId),
        ]),
      );
    const directoryOf = (id: string) => {
      const repository = repositories.find((row) => row.id === id);
      if (!repository) throw new Error(`Repository ${id} is gone`);
      return this.materializer.open(repository);
    };
    const headDirectory = await directoryOf(repositoryId);

    for (const pull of affected) {
      const { before, after } = moved.get(pull.headRef)!;
      const baseDirectory = await directoryOf(pull.baseRepositoryId);
      const alternates =
        pull.baseRepositoryId === repositoryId ? [] : [headDirectory];
      const baseSha = await resolveCommit(
        baseDirectory,
        `${BRANCH_PREFIX}${pull.baseRef}`,
      );
      const forced =
        before !== null && !(await isAncestor(headDirectory, before, after));
      // a rewritten head's old tip may be gone, and git refuses to exclude an object it cannot find
      const previous = before && (await resolveCommit(headDirectory, before));

      const commits = await commitsAdded({
        gitDir: baseDirectory,
        alternates,
        tip: after,
        exclude: [baseSha, previous].filter((sha) => sha !== null),
      });
      // pushes are recorded unawaited and can finish out of order; only the one that left the head where it is names the last pusher
      const current = await resolveCommit(
        await directoryOf(repositoryId),
        `${BRANCH_PREFIX}${pull.headRef}`,
      );
      await this.db.transaction(async (tx) => {
        if (current === after) {
          await tx
            .update(schema.pullRequest)
            .set({ headPushedById: pushedBy })
            .where(eq(schema.pullRequest.issueId, pull.issueId));
        }
        await recordCommitEvents(tx, {
          issueId: pull.issueId,
          actorId: pushedBy,
          commits,
          forced: forced ? { before, after } : undefined,
        });
        // webhooks only: nobody's inbox fills up with every push to a request they follow
        await publishEvent(tx, {
          type: 'pull_request.synchronized',
          repositoryId: pull.baseRepositoryId,
          actorId: pushedBy,
          payload: {
            issueId: pull.issueId,
            before: before ?? ZERO_OID.toString('hex'),
            after,
            forced,
            commits: commits.toReversed().slice(0, MAX_PUSH_COMMITS),
          },
        });
      });
    }
  }
}

/** Each branch the push moved, by name, with where it was and where it is now. A deleted branch is left out: it adds nothing, and its requests show the branch as gone. */
function branchMoves(transitions: RefTransition[]) {
  return new Map(
    transitions
      .filter(
        ({ ref, newOid }) =>
          ref.startsWith(BRANCH_PREFIX) && !newOid.equals(ZERO_OID),
      )
      .map(({ ref, oldOid, newOid }) => [
        ref.slice(BRANCH_PREFIX.length),
        {
          before: oldOid.equals(ZERO_OID) ? null : oldOid.toString('hex'),
          after: newOid.toString('hex'),
        },
      ]),
  );
}

/** Each branch the push deleted, by name, with the commit it pointed at. */
function branchDeletions(transitions: RefTransition[]) {
  return new Map(
    transitions
      .filter(
        ({ ref, newOid }) =>
          ref.startsWith(BRANCH_PREFIX) && newOid.equals(ZERO_OID),
      )
      .map(({ ref, oldOid }) => [
        ref.slice(BRANCH_PREFIX.length),
        oldOid.toString('hex'),
      ]),
  );
}
