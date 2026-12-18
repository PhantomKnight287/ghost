import { schema } from '@ghost/db';
import { and, eq, TransactionRollbackError } from 'drizzle-orm';

import type { Transaction } from '../db/executor.js';
import { closeIssue } from '../issues/close-issue.js';
import { advanceStack } from './advance-stack.js';

/** What a closing request records: the range it is read from from then on, and when its base already holds its head, the merge it really is. */
export type Closing =
  | { state: 'closed'; closedBaseSha: string; headSha: string }
  | {
      state: 'merged';
      mergeCommitSha: string;
      closedBaseSha: string;
      headSha: string;
    };

/** Closes an open pull request and its issue in one go, as `closing` says: merged by its merge commit, or closed on its range; with no `closing`, closed and read as before. `baseRef` is the base `closing` was worked out on: a request retargeted since stays open when `onBase` says the close was about that base, and otherwise closes without the stale range, for the backfill to pin. A merge advances its stack, and `retargeted` names the request that now targets the stack base, whose refs the caller syncs once this commits. Null when it was no longer open or stayed open, so two racing closes record one. */
export async function closePullRequest(
  tx: Transaction,
  {
    issueId,
    actorId,
    closing,
    baseRef,
    onBase = false,
  }: {
    issueId: string;
    actorId: string | null;
    closing: Closing | null;
    baseRef: string;
    onBase?: boolean;
  },
) {
  for (;;) {
    // Read unlocked, then the stack locked before the issue and request rows, in the order a merge of the stack takes them.
    const [membership] = await tx
      .select({ stackId: schema.pullRequestStackEntry.stackId })
      .from(schema.pullRequestStackEntry)
      .innerJoin(
        schema.pullRequest,
        eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
      )
      .where(eq(schema.pullRequest.issueId, issueId));
    try {
      return await tx.transaction(async (savepoint) => {
        if (membership)
          await savepoint
            .select({ id: schema.pullRequestStack.id })
            .from(schema.pullRequestStack)
            .where(eq(schema.pullRequestStack.id, membership.stackId))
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
        if ((joined?.stackId ?? null) !== (membership?.stackId ?? null))
          savepoint.rollback();
        const retargetedSince = pull !== undefined && pull.baseRef !== baseRef;
        if (retargetedSince && onBase) return null;
        const kept = retargetedSince ? null : closing;
        const merged = kept?.state === 'merged' ? kept : null;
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
              })
            : null;
        await savepoint
          .update(schema.pullRequest)
          .set({
            state: 'closed',
            ...kept,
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
