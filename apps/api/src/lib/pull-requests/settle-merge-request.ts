import { schema } from '@ghost/db';
import { and, eq, sql } from 'drizzle-orm';

import type { Executor } from '../db/executor.js';
import { MergeInterruptedError } from './stacks.errors.js';

/** Takes a merge's lock until `tx` ends, without waiting. True means it was free: the instance that owned the merge has let go of it or is gone. */
export async function takeMergeLock(tx: Executor, id: string) {
  const {
    rows: [lock],
  } = await tx.execute<{ locked: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${id}, 0)) as locked`,
  );
  return lock!.locked;
}

/** Records a merge's outcome. Only a pending row moves: an owner that finished between a settler's read and its lock has already written the answer. */
export function finishMergeRequest(
  executor: Executor,
  id: string,
  outcome:
    | { status: 'merged'; sha: string }
    | { status: 'failed'; message: string },
) {
  return executor
    .update(schema.pullRequestMergeRequest)
    .set({ ...outcome, updatedAt: new Date() })
    .where(
      and(
        eq(schema.pullRequestMergeRequest.id, id),
        eq(schema.pullRequestMergeRequest.status, 'pending'),
      ),
    );
}

/** Settles a pending merge whose owner is gone, from whether its request merged, and says whether it is settled. A transaction lock: the owner's session lock refuses it, so a merge still owned stays pending. */
export async function settleMergeRequest(tx: Executor, id: string) {
  if (!(await takeMergeLock(tx, id))) return false;
  // Shared on the request's row: a merge whose owner dropped its lock after checking it still holds the row until it lands, and reads merged here once it has.
  const [target] = await tx
    .select({
      state: schema.pullRequest.state,
      mergeCommitSha: schema.pullRequest.mergeCommitSha,
    })
    .from(schema.pullRequestMergeRequest)
    .innerJoin(
      schema.pullRequest,
      eq(schema.pullRequest.id, schema.pullRequestMergeRequest.pullRequestId),
    )
    .where(eq(schema.pullRequestMergeRequest.id, id))
    .for('share', { of: schema.pullRequest });
  await finishMergeRequest(
    tx,
    id,
    target!.state === 'merged'
      ? { status: 'merged', sha: target!.mergeCommitSha! }
      : { status: 'failed', message: new MergeInterruptedError().message },
  );
  return true;
}
