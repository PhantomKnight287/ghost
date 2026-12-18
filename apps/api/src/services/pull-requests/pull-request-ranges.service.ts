import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { errorMessage } from '../../lib/error-message.js';
import { hasObject } from '../../lib/git/diff/diff.js';
import { landingCommit } from '../../lib/git/merge/landing-commit.js';
import type { Closing } from '../../lib/pull-requests/close-pull-request.js';
import { pullHeadRef } from '../../lib/git/refs/pull-refs.js';
import { runGit } from '../../lib/git/exec/run-git.js';
import { resolveCommit, toBranchRef } from '../../lib/git/tree/resolve-ref.js';
import type { Executor } from '../../lib/db/executor.js';
import { CommitNotFoundError } from '../../lib/repositories/repositories.errors.js';
import { RepositoryMaterializerService } from '../git/materializer/repository-materializer.service.js';

type Tips = { baseSha?: string; baseBefore?: string; headSha?: string };

/** Where a request's branches stand: what a closing request keeps, so its diff outlives them. */
@Injectable()
export class PullRequestRangesService {
  private readonly logger = new Logger(PullRequestRangesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly materializer: RepositoryMaterializerService,
  ) {}

  /** The commit the branch named exactly `branch` points at, or null once the repository or the branch is gone; `executor` is the transaction a caller already holds, so the lookup takes no second connection. */
  // A property, so callers hand it on as a BranchTip without binding it.
  readonly branchTip = async (
    repositoryId: string | null,
    branch: string,
    executor: Executor = this.db,
  ) => {
    if (!repositoryId) return null;
    const [repository] = await executor
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, repositoryId));
    if (!repository) return null;
    // show-ref reads one ref by its full name, where rev-parse would also take `main~1` for a branch.
    const oid = await runGit({
      args: ['show-ref', '--verify', '--hash', toBranchRef(branch)],
      gitDir: await this.materializer.open(repository),
    }).catch(() => '');
    return oid.trim() || null;
  };

  /** What closing the request records: the range it closed on, or, when its base already holds its head through a merge commit, the merge it really is, as a push whose merge is still being recorded leaves it. `tips` stands in for a branch a push just deleted or moved; with `baseBefore`, the base that push replaced, a head the push brought in is merged by it, a fast-forward included. Null when either branch is gone, the base cannot read the head because its pull ref was never copied, or the base took the head by a fast-forward whose earlier base is not known here; the request then keeps no range and is read as before. A git that fails is null too, so a close never waits on storage: the request is left for the backfill to pin. */
  async atClose(
    pullRequest: {
      id: string;
      baseRepositoryId: string;
      baseRef: string;
      headRepositoryId: string | null;
      headRef: string;
    },
    tips: Tips = {},
  ): Promise<Closing | null> {
    try {
      return await this.capture(pullRequest, tips);
    } catch (error) {
      this.logger.warn(
        `Closing pull request ${pullRequest.id} keeps no range, for the backfill to pin: ${errorMessage(error)}`,
      );
      return null;
    }
  }

  private async capture(
    pullRequest: {
      baseRepositoryId: string;
      baseRef: string;
      headRepositoryId: string | null;
      headRef: string;
    },
    tips: Tips,
  ): Promise<Closing | null> {
    const [repository] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, pullRequest.baseRepositoryId));
    if (!repository) return null;
    const gitDir = await this.materializer.open(repository);
    const [baseTip, headSha] = await Promise.all([
      tips.baseSha ?? resolveCommit(gitDir, toBranchRef(pullRequest.baseRef)),
      tips.headSha ??
        this.branchTip(pullRequest.headRepositoryId, pullRequest.headRef),
    ]);
    if (!baseTip || !headSha || !(await hasObject(gitDir, headSha)))
      return null;

    if (tips.baseBefore) {
      const landing = await landingCommit({
        gitDir,
        head: headSha,
        tip: baseTip,
        since: tips.baseBefore,
      });
      if (landing)
        return {
          state: 'merged' as const,
          mergeCommitSha: landing,
          closedBaseSha: tips.baseBefore,
          headSha,
        };
    }

    const landing = await this.landingOf(gitDir, headSha, baseTip);
    if (landing.kind === 'merged')
      return {
        state: 'merged' as const,
        mergeCommitSha: landing.mergeCommitSha,
        closedBaseSha: landing.closedBaseSha,
        headSha,
      };
    if (landing.kind === 'fast-forward') return null;
    return { state: 'closed' as const, closedBaseSha: baseTip, headSha };
  }

  /** How `head` stands against `baseTip`: brought in by a merge commit, whose first parent is the base it was made on; brought in by a fast-forward; or not in it at all. */
  private async landingOf(gitDir: string, head: string, baseTip: string) {
    const landing = await landingCommit({ gitDir, head, tip: baseTip });
    if (!landing) return { kind: 'apart' as const };
    if (landing === head) return { kind: 'fast-forward' as const };
    // a merge commit that is not the head always has the base it was made on as its first parent
    const closedBaseSha = await resolveCommit(gitDir, `${landing}^1`);
    if (!closedBaseSha) throw new CommitNotFoundError(`${landing}^1`);
    return {
      kind: 'merged' as const,
      mergeCommitSha: landing,
      closedBaseSha,
    };
  }

  /** For a request closed before its range was kept, and that Ghost did not merge: what it is found to be, and with `apply` what is written. The head is the head branch as it stands, or once that is gone the request's pull ref. A head that reached the base through a merge commit makes it merged by that commit, read from the base just before it, and its close becomes the merge. A fast-forward is only reported, since the base before it was never recorded, as is a head the base cannot read or one whose pull ref may be stale. Anything else is pinned to the branches as they stand, so its diff stops moving. A write lands only while the request is still on the closure inspected. */
  async repairClosed(pullRequestId: string, { apply }: { apply: boolean }) {
    const [pull] = await this.db
      .select({
        issueId: schema.pullRequest.issueId,
        state: schema.pullRequest.state,
        mergeCommitSha: schema.pullRequest.mergeCommitSha,
        closedBaseSha: schema.pullRequest.closedBaseSha,
        number: schema.issue.number,
        closedAt: schema.issue.closedAt,
        baseRef: schema.pullRequest.baseRef,
        headRepositoryId: schema.pullRequest.headRepositoryId,
        headRef: schema.pullRequest.headRef,
        headSha: schema.pullRequest.headSha,
        pullRefsBlocked: schema.pullRequest.pullRefsBlocked,
        repository: schema.repository,
      })
      .from(schema.pullRequest)
      .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
      .innerJoin(
        schema.repository,
        eq(schema.repository.id, schema.pullRequest.baseRepositoryId),
      )
      .where(eq(schema.pullRequest.id, pullRequestId));
    if (
      !pull ||
      pull.state !== 'closed' ||
      pull.mergeCommitSha ||
      pull.closedBaseSha
    )
      return { outcome: 'kept' as const };

    const gitDir = await this.materializer.open(pull.repository);
    const baseTip = await resolveCommit(gitDir, toBranchRef(pull.baseRef));
    if (!baseTip) return { outcome: 'base-gone' as const };
    const branchHead = await this.branchTip(
      pull.headRepositoryId,
      pull.headRef,
    );
    // a pull ref left behind by a blocked copy is an older head than the one the request closed on
    if (!branchHead && pull.pullRefsBlocked)
      return { outcome: 'uncertain' as const };
    const head =
      branchHead ??
      (await resolveCommit(gitDir, pullHeadRef(pull.number))) ??
      pull.headSha;
    if (!(await hasObject(gitDir, head)))
      return { outcome: 'unreadable' as const, head };
    const landing = await this.landingOf(gitDir, head, baseTip);
    if (landing.kind === 'fast-forward')
      return { outcome: 'fast-forward' as const, head };
    if (!apply)
      return landing.kind === 'apart'
        ? { outcome: 'pinned' as const, closedBaseSha: baseTip, head }
        : {
            outcome: 'merged' as const,
            mergeCommitSha: landing.mergeCommitSha,
          };

    return this.db.transaction(async (tx) => {
      const [issue] = await tx
        .select({
          state: schema.issue.state,
          closedAt: schema.issue.closedAt,
        })
        .from(schema.issue)
        .where(eq(schema.issue.id, pull.issueId))
        .for('update');
      if (
        issue?.state !== 'closed' ||
        issue.closedAt?.getTime() !== pull.closedAt?.getTime()
      )
        return { outcome: 'kept' as const };
      const unrepaired = and(
        eq(schema.pullRequest.id, pullRequestId),
        eq(schema.pullRequest.state, 'closed'),
        isNull(schema.pullRequest.mergeCommitSha),
        isNull(schema.pullRequest.closedBaseSha),
      );

      if (landing.kind === 'apart') {
        const pinned = await tx
          .update(schema.pullRequest)
          .set({ closedBaseSha: baseTip, headSha: head })
          .where(unrepaired)
          .returning({ id: schema.pullRequest.id });
        return pinned.length
          ? { outcome: 'pinned' as const, closedBaseSha: baseTip, head }
          : { outcome: 'kept' as const };
      }

      const { mergeCommitSha, closedBaseSha } = landing;
      const merged = await tx
        .update(schema.pullRequest)
        .set({
          state: 'merged',
          mergeCommitSha,
          headSha: head,
          closedBaseSha,
          mergedAt: pull.closedAt ?? new Date(),
        })
        .where(unrepaired)
        .returning({ id: schema.pullRequest.id });
      if (!merged.length) return { outcome: 'kept' as const };
      // the issue is locked on the closure inspected, so its latest close is that closure's
      const [close] = await tx
        .select({ id: schema.issueEvent.id })
        .from(schema.issueEvent)
        .where(
          and(
            eq(schema.issueEvent.issueId, pull.issueId),
            eq(schema.issueEvent.type, 'closed'),
          ),
        )
        .orderBy(desc(schema.issueEvent.createdAt))
        .limit(1);
      if (close)
        await tx
          .update(schema.issueEvent)
          .set({ type: 'merged', commitSha: mergeCommitSha })
          .where(eq(schema.issueEvent.id, close.id));
      return { outcome: 'merged' as const, mergeCommitSha };
    });
  }
}
