import { schema } from '@ghost/db';
import { and, asc, eq, lte, ne, sql } from 'drizzle-orm';

import { recordEdit } from '../edits/record-edit.js';
import { publishEvent } from '../events/events.js';
import type { Transaction } from '../db/executor.js';
import { pgErrorCode } from '../db/pg-error-code.js';
import type { BranchTip } from './advance-stack.js';
import { lockBaseBranch } from './base-branch-lock.js';

const UNIQUE_VIOLATION = '23505';

/** Retargets each open entry of the stack based on `deletedRef`, the stack's base, to the default branch, as GitHub does when a stack's base is deleted, and moves the stack's base with them; a stack with an unmerged entry from the default branch, and an entry whose head already has an open request into it, are left to close. Only a stack made, and entries opened, by `receivedAt`. Returns the retargeted pull request ids, whose refs the caller syncs after the commit. */
export async function retargetDeletedStackBase(
  tx: Transaction,
  {
    stackId,
    deletedRef,
    defaultBranch,
    actorId,
    receivedAt,
    branchTip,
  }: {
    stackId: string;
    deletedRef: string;
    defaultBranch: string;
    actorId: string | null;
    receivedAt: Date;
    branchTip: BranchTip;
  },
): Promise<string[]> {
  if (deletedRef === defaultBranch) return [];
  // Read unlocked for the branch locks, which come first; a stack's base is checked again under its row lock.
  const [read] = await tx
    .select({ repositoryId: schema.pullRequestStack.repositoryId })
    .from(schema.pullRequestStack)
    .where(eq(schema.pullRequestStack.id, stackId));
  if (!read) return [];
  for (const branch of [deletedRef, defaultBranch].sort())
    await lockBaseBranch(tx, read.repositoryId, branch);
  const [stack] = await tx
    .select({
      baseRef: schema.pullRequestStack.baseRef,
      createdAt: schema.pullRequestStack.createdAt,
    })
    .from(schema.pullRequestStack)
    .where(eq(schema.pullRequestStack.id, stackId))
    .for('update');
  // One made after the push was received sits on the branch restored since, not on the one deleted.
  if (stack?.baseRef !== deletedRef || stack.createdAt > receivedAt) return [];
  // Git refuses to delete the branch HEAD names, but the row's default may still name one that is gone.
  if (!(await branchTip(read.repositoryId, defaultBranch, tx))) return [];

  // An unmerged entry whose head is the default branch could not sit on a stack based on it, so the stack stays and its requests close.
  const [fromDefault] = await tx
    .select({ id: schema.pullRequest.id })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequest,
      eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
    )
    .where(
      and(
        eq(schema.pullRequestStackEntry.stackId, stackId),
        ne(schema.pullRequest.state, 'merged'),
        eq(schema.pullRequest.headRef, defaultBranch),
      ),
    )
    .limit(1);
  if (fromDefault) return [];

  const entries = await tx
    .select({
      id: schema.pullRequest.id,
      issueId: schema.pullRequest.issueId,
      headRef: schema.pullRequest.headRef,
    })
    .from(schema.pullRequestStackEntry)
    .innerJoin(
      schema.pullRequest,
      eq(schema.pullRequest.id, schema.pullRequestStackEntry.pullRequestId),
    )
    .innerJoin(schema.issue, eq(schema.issue.id, schema.pullRequest.issueId))
    .where(
      and(
        eq(schema.pullRequestStackEntry.stackId, stackId),
        eq(schema.pullRequest.state, 'open'),
        eq(schema.pullRequest.baseRef, deletedRef),
        lte(schema.issue.createdAt, receivedAt),
      ),
    )
    .orderBy(asc(schema.pullRequestStackEntry.position));

  const retargeted: string[] = [];
  for (const entry of entries) {
    // issue before request, as closing and merging take them
    await tx
      .select({ id: schema.issue.id })
      .from(schema.issue)
      .where(eq(schema.issue.id, entry.issueId))
      .for('no key update');
    const [pull] = await tx
      .select({
        state: schema.pullRequest.state,
        baseRef: schema.pullRequest.baseRef,
      })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.id, entry.id))
      .for('update');
    if (pull?.state !== 'open' || pull.baseRef !== deletedRef) continue;
    // An open request already comparing these branches keeps them: the savepoint keeps pull_request_open_branch_idx from failing the others.
    const moved = await tx
      .transaction(async (savepoint) => {
        await savepoint
          .update(schema.pullRequest)
          .set({ baseRef: defaultBranch })
          .where(eq(schema.pullRequest.id, entry.id));
      })
      .then(
        () => true,
        (error: unknown) => {
          if (pgErrorCode(error) === UNIQUE_VIOLATION) return false;
          throw error;
        },
      );
    if (!moved) continue;
    await tx.insert(schema.issueEvent).values([
      {
        issueId: entry.issueId,
        actorId,
        type: 'base_ref_deleted',
        details: { ref: deletedRef },
        // the retarget was written at the same now(); the deletion that caused it reads first
        createdAt: sql`now() - interval '1 millisecond'`,
      },
      {
        issueId: entry.issueId,
        actorId,
        type: 'automatic_base_change_succeeded',
        details: { from: deletedRef, to: defaultBranch },
      },
    ]);
    const changes = await recordEdit(tx, {
      repositoryId: read.repositoryId,
      targetType: 'issue',
      targetId: entry.issueId,
      editorId: actorId,
      before: { base: deletedRef },
      after: { base: defaultBranch },
    });
    await publishEvent(tx, {
      type: 'issue.edited',
      repositoryId: read.repositoryId,
      actorId,
      payload: { issueId: entry.issueId, changes: changes! },
    });
    retargeted.push(entry.id);
  }
  if (retargeted.length)
    await tx
      .update(schema.pullRequestStack)
      .set({ baseRef: defaultBranch })
      .where(eq(schema.pullRequestStack.id, stackId));
  return retargeted;
}
