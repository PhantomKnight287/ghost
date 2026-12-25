import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, lte, or, sql } from 'drizzle-orm';

import type { Transaction } from '../../lib/db/executor.js';
import { DATABASE } from '../../database/database.module.js';
import { MAX_PUSH_COMMITS, publishEvent } from '../../lib/events/events.js';
import { hasObject, isAncestor } from '../../lib/git/diff/diff.js';
import {
  BRANCH_PREFIX,
  resolveCommit,
  resolveDefaultRef,
} from '../../lib/git/tree/resolve-ref.js';
import { type RefTransition, ZERO_OID } from '../../lib/git/wal/wal.types.js';
import {
  commitsAdded,
  recordCommitEvents,
} from '../../lib/pull-requests/commit-events.js';
import { RepositoryMaterializerService } from '../git/materializer/repository-materializer.service.js';
import { PullRefsService } from '../git/pull-refs/pull-refs.service.js';
import { errorMessage } from '../../lib/error-message.js';
import { landingCommit } from '../../lib/git/merge/landing-commit.js';
import { lockBaseBranch } from '../../lib/pull-requests/base-branch-lock.js';
import { retargetDeletedStackBase } from '../../lib/pull-requests/retarget-deleted-stack-base.js';
import {
  closePullRequest,
  RETARGETED,
} from '../../lib/pull-requests/close-pull-request.js';
import { MergedPullReferencesService } from '../issues/merged-pull-references.service.js';
import { PullRequestRangesService } from './pull-request-ranges.service.js';

const landable = {
  id: schema.pullRequest.id,
  issueId: schema.pullRequest.issueId,
  baseRepositoryId: schema.pullRequest.baseRepositoryId,
  baseRef: schema.pullRequest.baseRef,
  headRepositoryId: schema.pullRequest.headRepositoryId,
  headRef: schema.pullRequest.headRef,
};
type Landable = Pick<
  typeof schema.pullRequest.$inferSelect,
  keyof typeof landable
>;

/** The deletion a request closed with, dated just before the close, which was written at the same now(), so it reads first. */
const recordDeletion = (
  tx: Transaction,
  event: Pick<
    typeof schema.issueEvent.$inferInsert,
    'issueId' | 'actorId' | 'type' | 'commitSha' | 'details'
  >,
) =>
  tx.insert(schema.issueEvent).values({
    ...event,
    createdAt: sql`now() - interval '1 millisecond'`,
  });

/** Puts what a push did to open pull requests into their timelines: commits added to a head, and a head brought into its base, which merges the request. Every writer of a branch calls it once the push has landed: git pushes, applied suggestions, and merges into a branch another request is from. */
@Injectable()
export class PullRequestPushesService {
  private readonly logger = new Logger(PullRequestPushesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly materializer: RepositoryMaterializerService,
    private readonly ranges: PullRequestRangesService,
    private readonly pullRefs: PullRefsService,
    private readonly mergedReferences: MergedPullReferencesService,
  ) {}

  /** Never rejects: the push it follows has already landed, and a missing timeline entry must not fail it. */
  async recordPush(push: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
  }) {
    // a request opened after the push, on a branch restored since, is not the deleted branch's
    const receivedAt = new Date();
    await Promise.all([
      this.recordMergesAndDeletions(push, receivedAt),
      this.recordHeads(push).catch((error: unknown) =>
        this.logger.warn(
          `Pull request commits were not recorded for ${push.repositoryId}: ${errorMessage(error)}`,
        ),
      ),
    ]);
  }

  /** One after the other: a push may land a stack and delete its branches, and a request still waiting to be recorded merged must not first be closed for its deleted branch. */
  private async recordMergesAndDeletions(
    push: Parameters<PullRequestPushesService['recordPush']>[0],
    receivedAt: Date,
  ) {
    await this.recordMerges(push).catch((error: unknown) =>
      this.logger.warn(
        `Pull requests merged by a push were not recorded for ${push.repositoryId}: ${errorMessage(error)}`,
      ),
    );
    await this.recordDeletions({ ...push, receivedAt }).catch(
      (error: unknown) =>
        this.logger.warn(
          `Pull requests on deleted branches were not closed for ${push.repositoryId}: ${errorMessage(error)}`,
        ),
    );
  }

  /** Closes each open request whose head or base branch this push deleted, as GitHub does, read from where the branches stood. A deleted head is recorded on the timeline, and copied into the base first so the closed request can still be read. A head its base already holds is the merge it really is: through a merge commit, as Ghost Sync deletes a branch GitHub merged right after pushing the merge, or through this same push moving the base. One request failing leaves the others to close. */
  private async recordDeletions({
    repositoryId,
    transitions,
    pushedBy,
    receivedAt,
  }: {
    repositoryId: string;
    transitions: RefTransition[];
    pushedBy: string | null;
    receivedAt: Date;
  }) {
    const deleted = branchDeletions(transitions);
    if (deleted.size === 0) return;
    const moved = branchMoves(transitions);

    const affected = await this.db.transaction(async (tx) => {
      // A retarget onto one of these branches checks it still exists under the same lock, so it either committed before this read or was refused. Sorted, so two deletions take them in one order.
      for (const branch of [...deleted.keys()].sort())
        await lockBaseBranch(tx, repositoryId, branch);
      return tx
        .select({
          id: schema.pullRequest.id,
          issueId: schema.pullRequest.issueId,
          baseRepositoryId: schema.pullRequest.baseRepositoryId,
          baseRef: schema.pullRequest.baseRef,
          headRepositoryId: schema.pullRequest.headRepositoryId,
          headRef: schema.pullRequest.headRef,
        })
        .from(schema.pullRequest)
        .innerJoin(
          schema.issue,
          eq(schema.issue.id, schema.pullRequest.issueId),
        )
        .where(
          and(
            eq(schema.pullRequest.state, 'open'),
            lte(schema.issue.createdAt, receivedAt),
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
    });

    const requests = affected.map((pull) => ({
      pull,
      headDeleted:
        pull.headRepositoryId === repositoryId
          ? deleted.get(pull.headRef)
          : undefined,
    }));
    const close = async ({ pull, headDeleted }: (typeof requests)[number]) => {
      const baseDeleted =
        pull.baseRepositoryId === repositoryId
          ? deleted.get(pull.baseRef)
          : undefined;
      const baseMoved =
        pull.baseRepositoryId === repositoryId
          ? moved.get(pull.baseRef)
          : undefined;
      await this.closeDeleted(pull, {
        pushedBy,
        headDeleted,
        baseSha: baseDeleted ?? baseMoved?.after,
        baseBefore: baseMoved?.before ?? undefined,
        deleted,
      }).catch((error: unknown) =>
        this.logger.warn(
          `Pull request ${pull.id} was not closed for its deleted branch: ${errorMessage(error)}`,
        ),
      );
    };
    // Requests whose head went first: one this push merged advances its stack, so a request based on that head moves to the stack base instead of closing with its deleted base. Those on a surviving base come first, so a stack whose every head went advances from its bottom.
    const headless = requests.filter((each) => each.headDeleted);
    for (const each of [
      ...headless.filter(({ pull }) => !deleted.has(pull.baseRef)),
      ...headless.filter(({ pull }) => deleted.has(pull.baseRef)),
    ])
      await close(each);
    // Then the stacks on a deleted base, which move to the default branch; the closes that follow leave a request retargeted since open.
    await this.retargetStacks({
      repositoryId,
      deleted,
      pushedBy,
      receivedAt,
    }).catch((error: unknown) =>
      this.logger.warn(
        `Stacks on deleted branches were not retargeted for ${repositoryId}: ${errorMessage(error)}`,
      ),
    );
    for (const each of requests.filter((each) => !each.headDeleted))
      await close(each);
  }

  /** As GitHub does, each stack whose base branch this push deleted moves to the default branch, with its open requests on that base, instead of their closing. One stack failing leaves its requests to close. */
  private async retargetStacks({
    repositoryId,
    deleted,
    pushedBy,
    receivedAt,
  }: {
    repositoryId: string;
    deleted: Map<string, string>;
    pushedBy: string | null;
    receivedAt: Date;
  }) {
    const stacks = await this.db
      .select({
        id: schema.pullRequestStack.id,
        baseRef: schema.pullRequestStack.baseRef,
      })
      .from(schema.pullRequestStack)
      .where(
        and(
          eq(schema.pullRequestStack.repositoryId, repositoryId),
          inArray(schema.pullRequestStack.baseRef, [...deleted.keys()]),
        ),
      );
    if (stacks.length === 0) return;
    const [repository] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, repositoryId));
    if (!repository) return;
    // The row names it once set; only one that never was is read from HEAD.
    const defaultBranch =
      repository.defaultBranch ??
      (
        await resolveDefaultRef({
          gitDir: await this.materializer.open(repository),
        })
      ).replace(/^refs\/heads\//, '');
    for (const stack of stacks) {
      const retargeted = await this.db
        .transaction((tx) =>
          retargetDeletedStackBase(tx, {
            stackId: stack.id,
            deletedRef: stack.baseRef,
            defaultBranch,
            actorId: pushedBy,
            receivedAt,
            branchTip: this.ranges.branchTip,
          }),
        )
        .catch((error: unknown) => {
          this.logger.warn(
            `Stack ${stack.id} was not retargeted off its deleted base: ${errorMessage(error)}`,
          );
          return [];
        });
      for (const id of retargeted) this.pullRefs.syncInBackground(id);
    }
  }

  private async closeDeleted(
    pull: {
      id: string;
      issueId: string;
      baseRepositoryId: string;
      baseRef: string;
      headRepositoryId: string | null;
      headRef: string;
    },
    {
      pushedBy,
      headDeleted,
      baseSha,
      baseBefore,
      deleted,
    }: {
      pushedBy: string | null;
      headDeleted?: string;
      baseSha?: string;
      baseBefore?: string;
      deleted: Map<string, string>;
    },
  ) {
    if (headDeleted)
      // a copy that fails or is over quota leaves the request closing with no range
      await this.pullRefs
        .sync(pull.id, headDeleted)
        .catch((error: unknown) =>
          this.logger.warn(
            `Pull request ${pull.id} head ${headDeleted} was not kept: ${errorMessage(error)}`,
          ),
        );
    const closing = await this.ranges.atClose(pull, {
      headSha: headDeleted,
      baseSha,
      baseBefore,
    });
    const closed = await this.db.transaction(async (tx) => {
      const target = {
        issueId: pull.issueId,
        actorId: pushedBy,
        branchTip: this.ranges.branchTip,
      };
      const tried = await closePullRequest(tx, {
        ...target,
        closing,
        baseRef: pull.baseRef,
        // a deleted base closes only the requests still on it, and one advanced off it since stays open
        onBase: !headDeleted,
      });
      // A deleted head closes the request whatever it targets now, without the range worked out on its old base.
      const closed =
        tried === RETARGETED
          ? await closePullRequest(tx, {
              ...target,
              closing: null,
              baseRef: pull.baseRef,
            })
          : tried;
      // As GitHub does, the deletion that caused the close is recorded with it: the head's with the commit it pointed at, else the base's.
      if (closed && closed !== RETARGETED)
        await recordDeletion(tx, {
          issueId: pull.issueId,
          actorId: pushedBy,
          ...(headDeleted
            ? { type: 'head_ref_deleted' as const, commitSha: headDeleted }
            : {
                type: 'base_ref_deleted' as const,
                // GitHub's timeline names the deleted branch, which the request no longer targets once retargeted
                details: { ref: pull.baseRef },
              }),
        });
      return closed === RETARGETED
        ? null
        : closed && {
            ...closed,
            merged: tried !== RETARGETED && closing?.state === 'merged',
          };
    });
    if (closed?.retargeted) this.pullRefs.syncInBackground(closed.retargeted);
    if (closed?.merged)
      await this.mergedReferences.close({
        issueId: pull.issueId,
        baseRepositoryId: pull.baseRepositoryId,
        baseRef: pull.baseRef,
        actorId: pushedBy,
      });
    // The push that landed this request may have landed those stacked on it.
    const above =
      closed?.merged && closed.retargeted
        ? await this.landable(closed.retargeted)
        : undefined;
    if (!above || !baseSha || !baseBefore) return;
    const [repository] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, above.baseRepositoryId));
    if (repository)
      await this.recordLanded(above, {
        baseDirectory: await this.materializer.open(repository),
        before: baseBefore,
        after: baseSha,
        below: headDeleted,
        deleted,
        pushedBy,
      });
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
      .select(landable)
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

    // One whose head this push deleted has no tip here, and is recordDeletions' to record.
    for (const pull of candidates)
      await this.recordLanded(pull, {
        baseDirectory,
        ...moved.get(pull.baseRef)!,
        pushedBy,
      });
  }

  /** Marks `pull` merged when the push that moved its base from `before` to `after` brought its head in, then does the same for each request its stack moves onto that base in turn, since one push may land a whole stack. `below` is what the request is read from: the head of the request under it, or the base before the push. */
  private async recordLanded(
    pull: Landable,
    landed: {
      baseDirectory: string;
      before: string;
      after: string;
      below?: string;
      /** Tips of the pushed repository's branches this push deleted. */
      deleted?: Map<string, string>;
      pushedBy: string | null;
    },
  ): Promise<void> {
    const { baseDirectory, before, after, below = before, pushedBy } = landed;
    const headDeleted =
      pull.headRepositoryId === pull.baseRepositoryId
        ? landed.deleted?.get(pull.headRef)
        : undefined;
    const head =
      headDeleted ??
      (await this.ranges.branchTip(pull.headRepositoryId, pull.headRef));
    // a head the base cannot read, its pull ref never copied, cannot have landed in it
    if (!head || !(await hasObject(baseDirectory, head))) return;
    const landing = await landingCommit({
      gitDir: baseDirectory,
      head,
      tip: after,
      since: before,
    });
    if (!landing) return;

    const closed = await this.db.transaction(async (tx) => {
      const merged = await closePullRequest(tx, {
        issueId: pull.issueId,
        actorId: pushedBy,
        closing: {
          state: 'merged',
          mergeCommitSha: landing,
          closedBaseSha: below,
          headSha: head,
        },
        baseRef: pull.baseRef,
        onBase: true,
        branchTip: this.ranges.branchTip,
      });
      if (merged && headDeleted)
        await recordDeletion(tx, {
          issueId: pull.issueId,
          actorId: pushedBy,
          type: 'head_ref_deleted',
          commitSha: headDeleted,
        });
      return merged;
    });
    // onBase: a request retargeted since answers null, never RETARGETED
    if (!closed || closed === RETARGETED) return;
    await this.mergedReferences.close({
      issueId: pull.issueId,
      baseRepositoryId: pull.baseRepositoryId,
      baseRef: pull.baseRef,
      actorId: pushedBy,
    });
    if (!closed.retargeted) return;
    this.pullRefs.syncInBackground(closed.retargeted);
    const above = await this.landable(closed.retargeted);
    if (above) await this.recordLanded(above, { ...landed, below: head });
  }

  private async landable(id: string): Promise<Landable | undefined> {
    const [pull] = await this.db
      .select(landable)
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, id));
    return pull;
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
