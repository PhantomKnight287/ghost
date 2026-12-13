import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { landingCommit } from '../../lib/git/merge/landing-commit.js';
import type { Closing } from '../../lib/pull-requests/close-pull-request.js';
import { pullHeadRef } from '../../lib/git/refs/pull-refs.js';
import { resolveCommit, toBranchRef } from '../../lib/git/tree/resolve-ref.js';
import { RepositoryMaterializerService } from '../git/materializer/repository-materializer.service.js';

/** Where a request's branches stand: what a closing request keeps, so its diff outlives them. */
@Injectable()
export class PullRequestRangesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly materializer: RepositoryMaterializerService,
  ) {}

  /** The commit `branch` points at, or null once the repository or the branch is gone. */
  async branchTip(repositoryId: string | null, branch: string) {
    if (!repositoryId) return null;
    const [repository] = await this.db
      .select()
      .from(schema.repository)
      .where(eq(schema.repository.id, repositoryId));
    if (!repository) return null;
    return resolveCommit(
      await this.materializer.open(repository),
      toBranchRef(branch),
    );
  }

  /** What closing the request records: the range it closed on, or, when its base already holds its head through a merge commit, the merge it really is, as a push whose merge is still being recorded leaves it. `tips` stands in for a branch a push just deleted. Null when either branch is gone, or the base took the head by a fast-forward whose earlier base is not known here; the request then keeps no range and is read as before. */
  async atClose(
    pullRequest: {
      baseRepositoryId: string;
      baseRef: string;
      headRepositoryId: string | null;
      headRef: string;
    },
    tips: { baseSha?: string; headSha?: string } = {},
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
    if (!baseTip || !headSha) return null;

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
    const closedBaseSha = (await resolveCommit(gitDir, `${landing}^1`))!;
    return {
      kind: 'merged' as const,
      mergeCommitSha: landing,
      closedBaseSha,
    };
  }

  /** For a request closed before its range was kept, and that Ghost did not merge: what it is found to be, and with `apply` what is written. A head that reached the base through a merge commit makes it merged by that commit, read from the base just before it, and its close becomes the merge. A fast-forward is only reported, since the base before it was never recorded. Anything else is pinned to the branches as they stand, so its diff stops moving. */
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
        headSha: schema.pullRequest.headSha,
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
    const head =
      (await resolveCommit(gitDir, pullHeadRef(pull.number))) ?? pull.headSha;
    const landing = await this.landingOf(gitDir, head, baseTip);
    if (landing.kind === 'fast-forward')
      return { outcome: 'fast-forward' as const, head };

    if (landing.kind === 'apart') {
      if (apply)
        await this.db
          .update(schema.pullRequest)
          .set({ closedBaseSha: baseTip, headSha: head })
          .where(eq(schema.pullRequest.id, pullRequestId));
      return { outcome: 'pinned' as const, closedBaseSha: baseTip, head };
    }

    const { mergeCommitSha, closedBaseSha } = landing;
    if (apply)
      await this.db.transaction(async (tx) => {
        await tx
          .update(schema.pullRequest)
          .set({
            state: 'merged',
            mergeCommitSha,
            headSha: head,
            closedBaseSha,
            mergedAt: pull.closedAt ?? new Date(),
          })
          .where(eq(schema.pullRequest.id, pullRequestId));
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
      });
    return { outcome: 'merged' as const, mergeCommitSha };
  }
}
