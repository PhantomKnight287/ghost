import { schema } from '@ghost/db';
import { and, eq } from 'drizzle-orm';

import type { Executor } from '../db/executor.js';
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

/** Closes an open pull request and its issue in one go, as `closing` says: merged by its merge commit, or closed on its range; with no `closing`, closed and read as before. A merge advances its stack, and `retargeted` names the request that now targets the stack base, whose refs the caller syncs once this commits. Null when it was no longer open, so two racing closes record one. */
export async function closePullRequest(
  tx: Executor,
  {
    issueId,
    actorId,
    closing,
  }: { issueId: string; actorId: string | null; closing: Closing | null },
) {
  const merged = closing?.state === 'merged' ? closing : null;
  const row = await closeIssue(tx, {
    issueId,
    actorId,
    ...(merged && { type: 'merged', commitSha: merged.mergeCommitSha }),
  });
  if (!row) return null;
  const [pull] = await tx
    .select({ id: schema.pullRequest.id, state: schema.pullRequest.state })
    .from(schema.pullRequest)
    .where(eq(schema.pullRequest.issueId, issueId));
  // Before this request's row is written, so the stack is locked ahead of any pull request row, in StacksService's order.
  const retargeted =
    merged && pull?.state === 'open'
      ? await advanceStack(tx, { pullRequestId: pull.id })
      : null;
  await tx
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
}
