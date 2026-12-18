import { schema } from '@ghost/db';
import { and, eq, TransactionRollbackError } from 'drizzle-orm';

import type { Transaction } from '../db/executor.js';
import { closeIssue } from '../issues/close-issue.js';
import { type BranchTip, advanceStack } from './advance-stack.js';
import { lockBaseBranch } from './base-branch-lock.js';

/** What a closing request records: the range it is read from from then on, and when its base already holds its head, the merge it really is. */
export type Closing =
  | { state: 'closed'; closedBaseSha: string; headSha: string }
  | {
      state: 'merged';
      mergeCommitSha: string;
      closedBaseSha: string;
      headSha: string;
    };

/** What closePullRequest answers when `closing` was worked out on a base the request no longer targets, for a caller that can work it out again on the new one. */
export const RETARGETED = 'retargeted';

/** Closes an open pull request and its issue in one go, as `closing` says: merged by its merge commit, or closed on its range; with no `closing`, closed and read as before. `baseRef` is the base `closing` was worked out on: a request retargeted since stays open, and the answer is null when `onBase` says the close was about that base, else RETARGETED. A merge advances its stack, and `retargeted` names the request that now targets the stack base, whose refs the caller syncs once this commits. Null too when it was no longer open, so two racing closes record one. */
export async function closePullRequest(
  tx: Transaction,
  {
    issueId,
    actorId,
    closing,
    baseRef,
    onBase = false,
    branchTip,
  }: {
    issueId: string;
    actorId: string | null;
    closing: Closing | null;
    baseRef: string;
    onBase?: boolean;
    branchTip: BranchTip;
  },
) {
  for (;;) {
    // Read unlocked, then the base branch and the stack locked before the issue and request rows, in the order a merge of the stack takes them.
    const [read] = await tx
      .select({
        baseRepositoryId: schema.pullRequest.baseRepositoryId,
        stackId: schema.pullRequestStackEntry.stackId,
      })
      .from(schema.pullRequest)
      .leftJoin(
        schema.pullRequestStackEntry,
        eq(schema.pullRequestStackEntry.pullRequestId, schema.pullRequest.id),
      )
      .where(eq(schema.pullRequest.issueId, issueId));
    try {
      return await tx.transaction(async (savepoint) => {
        // A merge may advance the stack onto this branch, which a deletion of it must see or refuse.
        if (read && closing?.state === 'merged')
          await lockBaseBranch(savepoint, read.baseRepositoryId, baseRef);
        if (read?.stackId)
          await savepoint
            .select({ id: schema.pullRequestStack.id })
            .from(schema.pullRequestStack)
            .where(eq(schema.pullRequestStack.id, read.stackId))
            .for('update');
        // issue before request, as merging and reopening take them; no key update, so rows naming the issue can still be added meanwhile
        await savepoint
          .select({ id: schema.issue.id })
          .from(schema.issue)
          .where(eq(schema.issue.id, issueId))
          .for('no key update');
        const [pull] = await savepoint
          .select({
            id: schema.pullRequest.id,
            state: schema.pullRequest.state,
            baseRef: schema.pullRequest.baseRef,
          })
          .from(schema.pullRequest)
          .where(eq(schema.pullRequest.issueId, issueId))
          .for('update');
        // Stacking and retargeting lock the request's row, so both hold still from here. Read in a statement of its own: one that waited on the row lock would still read membership from before the stack committed.
        const [joined] = pull
          ? await savepoint
              .select({ stackId: schema.pullRequestStackEntry.stackId })
              .from(schema.pullRequestStackEntry)
              .where(eq(schema.pullRequestStackEntry.pullRequestId, pull.id))
          : [];
        // A stack joined or left since the unlocked read was not locked first: let go of the rows and start over.
        if ((joined?.stackId ?? null) !== (read?.stackId ?? null))
          savepoint.rollback();
        if (pull && pull.baseRef !== baseRef) {
          if (onBase) return null;
          // Without a range there is nothing worked out on the old base to go stale.
          if (closing) return RETARGETED;
        }
        const merged = closing?.state === 'merged' ? closing : null;
        const row = await closeIssue(savepoint, {
          issueId,
          actorId,
          ...(merged && { type: 'merged', commitSha: merged.mergeCommitSha }),
        });
        if (!row) return null;
        // Only once the close happened, and before this request's row is written: advanceStack reads it as the open entry being merged.
        const retargeted =
          merged && pull?.state === 'open'
            ? await advanceStack(savepoint, {
                pullRequestId: pull.id,
                landedOn: baseRef,
                branchTip,
              })
            : null;
        await savepoint
          .update(schema.pullRequest)
          .set({
            state: 'closed',
            ...closing,
            ...(merged && { mergedAt: new Date() }),
          })
          .where(
            and(
              eq(schema.pullRequest.issueId, issueId),
              eq(schema.pullRequest.state, 'open'),
            ),
          );
        return { ...row, retargeted };
      });
    } catch (error) {
      if (!(error instanceof TransactionRollbackError)) throw error;
    }
  }
}
