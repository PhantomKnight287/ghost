import { schema } from '@ghost/db';
import { asc, eq } from 'drizzle-orm';

import { publishEvent } from '../events/events.js';
import type { Transaction } from '../db/executor.js';

const UNIQUE_VIOLATION = '23505';

/** When the merged request is its stack's lowest unmerged entry and it landed on `landedOn`, the stack's base, retargets the next unmerged entry to the stack base and records base_ref_changed (actor null = Ghost). Returns the retargeted pull request id. It locks the stack row, and a stack is locked before any of its requests' or their issues' rows, so the transaction must already hold the stack lock if it has locked or written any of those rows; entries the transaction already marked merged read as merged. */
export async function advanceStack(
  tx: Transaction,
  { pullRequestId, landedOn }: { pullRequestId: string; landedOn: string },
): Promise<string | null> {
  // Read unlocked: a request in no stack, or folded into the one below, needs no lock at all.
  const [membership] = await tx
    .select({
      stackId: schema.pullRequestStackEntry.stackId,
      stackBaseRef: schema.pullRequestStack.baseRef,
    })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequestStack,
      eq(schema.pullRequestStack.id, schema.pullRequestStackEntry.stackId),
    )
    .where(eq(schema.pullRequestStackEntry.pullRequestId, pullRequestId));
  // Landed anywhere but the stack base, it was folded into the request below, whose branch the next one still targets.
  if (!membership || landedOn !== membership.stackBaseRef) return null;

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
        const failed = error as { code?: string; cause?: { code?: string } };
        if ((failed.code ?? failed.cause?.code) === UNIQUE_VIOLATION)
          return false;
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
  await publishEvent(tx, {
    type: 'issue.edited',
    repositoryId: stack.repositoryId,
    actorId: null,
    payload: { issueId: next.issueId },
  });
  return next.id;
}
