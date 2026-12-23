import { schema } from '@ghost/db';
import { asc, eq } from 'drizzle-orm';

import { recordEdit } from '../edits/record-edit.js';
import { publishEvent } from '../events/events.js';
import type { Executor, Transaction } from '../db/executor.js';
import { pgErrorCode } from '../db/pg-error-code.js';
import { lockBaseBranch } from './base-branch-lock.js';

/** Where a branch points, read through the caller's transaction; null once it is gone. */
export type BranchTip = (
  repositoryId: string,
  branch: string,
  executor: Executor,
) => Promise<string | null>;

const UNIQUE_VIOLATION = '23505';

/** When the merged request is its stack's lowest unmerged entry and it landed on `landedOn`, the stack's base, retargets the next unmerged entry to the stack base and records base_ref_changed (actor null = Ghost). Returns the retargeted pull request id; none while the stack base is gone, which a deletion ordered before it under the base-branch lock has already recorded. It takes the stack base's branch lock, then the stack row, and both come before any of the stack's requests' or their issues' rows: a transaction that has locked or written any of those rows must already hold both; entries the transaction already marked merged read as merged. */
export async function advanceStack(
  tx: Transaction,
  {
    pullRequestId,
    landedOn,
    branchTip,
  }: { pullRequestId: string; landedOn: string; branchTip: BranchTip },
): Promise<string | null> {
  // Read unlocked: a request in no stack, or folded into the one below, needs no lock at all.
  const [membership] = await tx
    .select({
      stackId: schema.pullRequestStackEntry.stackId,
      stackBaseRef: schema.pullRequestStack.baseRef,
      repositoryId: schema.pullRequestStack.repositoryId,
    })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequestStack,
      eq(schema.pullRequestStack.id, schema.pullRequestStackEntry.stackId),
    )
    .where(eq(schema.pullRequestStackEntry.pullRequestId, pullRequestId));
  // Landed anywhere but the stack base, it was folded into the request below, whose branch the next one still targets.
  if (!membership || landedOn !== membership.stackBaseRef) return null;
  // A stack's base and repository never change, so the unlocked read names the right branch.
  await lockBaseBranch(tx, membership.repositoryId, membership.stackBaseRef);

  // Waits out an add or unstack, which take this lock NOWAIT and fail with StackBusyError while it is held.
  const [stack] = await tx
    .select({
      baseRef: schema.pullRequestStack.baseRef,
      repositoryId: schema.pullRequestStack.repositoryId,
    })
    .from(schema.pullRequestStack)
    .where(eq(schema.pullRequestStack.id, membership.stackId))
    .for('update');
  if (!stack) return null;

  // Read again under the lock: an unstack that committed meanwhile may have taken the request out.
  const entries = await tx
    .select({
      id: schema.pullRequest.id,
      issueId: schema.pullRequest.issueId,
      state: schema.pullRequest.state,
      baseRef: schema.pullRequest.baseRef,
      headRef: schema.pullRequest.headRef,
    })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequest,
      eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
    )
    .where(eq(schema.pullRequestStackEntry.stackId, membership.stackId))
    .orderBy(asc(schema.pullRequestStackEntry.position));

  const index = entries.findIndex((entry) => entry.id === pullRequestId);
  if (index === -1) return null;
  if (entries.slice(0, index).some((entry) => entry.state !== 'merged'))
    return null;
  const next = entries.slice(index + 1).find((e) => e.state !== 'merged');
  // A request from the stack base itself cannot target it.
  if (
    !next ||
    next.state !== 'open' ||
    next.baseRef === stack.baseRef ||
    next.headRef === stack.baseRef
  )
    return null;

  if (!(await branchTip(stack.repositoryId, stack.baseRef, tx))) return null;

  // An open request already comparing these branches keeps them, however recently it was opened: the savepoint keeps pull_request_open_branch_idx from failing the merge this runs in.
  const retargeted = await tx
    .transaction(async (savepoint) => {
      await savepoint
        .update(schema.pullRequest)
        .set({ baseRef: stack.baseRef })
        .where(eq(schema.pullRequest.id, next.id));
    })
    .then(
      () => true,
      (error: unknown) => {
        if (pgErrorCode(error) === UNIQUE_VIOLATION) return false;
        throw error;
      },
    );
  if (!retargeted) return null;
  await tx.insert(schema.issueEvent).values({
    issueId: next.issueId,
    actorId: null,
    type: 'base_ref_changed',
    details: { from: next.baseRef, to: stack.baseRef },
  });
  const changes = await recordEdit(tx, {
    repositoryId: stack.repositoryId,
    targetType: 'issue',
    targetId: next.issueId,
    editorId: null,
    before: { base: next.baseRef },
    after: { base: stack.baseRef },
  });
  await publishEvent(tx, {
    type: 'issue.edited',
    repositoryId: stack.repositoryId,
    actorId: null,
    payload: { issueId: next.issueId, changes: changes! },
  });
  return next.id;
}
