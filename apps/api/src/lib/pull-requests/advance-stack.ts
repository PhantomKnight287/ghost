import { schema } from '@ghost/db';
import { and, asc, eq, ne } from 'drizzle-orm';

import { publishEvent } from '../events/events.js';
import type { Executor } from '../db/executor.js';

/** When the merged request is its stack's lowest unmerged entry and its base is the stack's base, retargets the next unmerged entry to the stack base and records base_ref_changed (actor null = Ghost). Returns the retargeted pull request id. It locks the stack row, and a stack is locked before any of its requests' or their issues' rows, so the transaction must already hold the stack lock if it has locked or written any of those rows; entries the transaction already marked merged read as merged. */
export async function advanceStack(
  tx: Executor,
  { pullRequestId }: { pullRequestId: string },
): Promise<string | null> {
  // Read unlocked: a request in no stack, or folded into the one below, needs no lock at all.
  const [membership] = await tx
    .select({
      stackId: schema.pullRequestStackEntry.stackId,
      baseRef: schema.pullRequest.baseRef,
      stackBaseRef: schema.pullRequestStack.baseRef,
    })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequest,
      eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
    )
    .innerJoin(
      schema.pullRequestStack,
      eq(schema.pullRequestStack.id, schema.pullRequestStackEntry.stackId),
    )
    .where(eq(schema.pullRequestStackEntry.pullRequestId, pullRequestId));
  // Merged into anything but the stack base, it was folded into the request below, whose branch the next one still targets.
  if (!membership || membership.baseRef !== membership.stackBaseRef)
    return null;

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
  if (index === -1 || entries[index]!.baseRef !== stack.baseRef) return null;
  if (entries.slice(0, index).some((entry) => entry.state !== 'merged'))
    return null;
  const next = entries.slice(index + 1).find((e) => e.state !== 'merged');
  if (!next || next.state !== 'open' || next.baseRef === stack.baseRef)
    return null;

  // An open request already comparing these branches keeps them; two would break the one-open-request-per-pair rule.
  const [duplicate] = await tx
    .select({ id: schema.pullRequest.id })
    .from(schema.pullRequest)
    .where(
      and(
        eq(schema.pullRequest.state, 'open'),
        eq(schema.pullRequest.baseRepositoryId, stack.repositoryId),
        eq(schema.pullRequest.baseRef, stack.baseRef),
        // a stack is one repository's branches
        eq(schema.pullRequest.headRepositoryId, stack.repositoryId),
        eq(schema.pullRequest.headRef, next.headRef),
        ne(schema.pullRequest.id, next.id),
      ),
    );
  if (duplicate) return null;

  await tx
    .update(schema.pullRequest)
    .set({ baseRef: stack.baseRef })
    .where(eq(schema.pullRequest.id, next.id));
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
