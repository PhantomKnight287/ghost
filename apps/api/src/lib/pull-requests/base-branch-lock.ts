import { sql } from 'drizzle-orm';

import type { Executor } from '../db/executor.js';

/** Orders retargeting requests at a branch against recording that branch's deletion, until `tx` ends: a retarget either commits before the deletion reads the requests on the branch, or finds the branch gone. */
export async function lockBaseBranch(
  tx: Executor,
  repositoryId: string,
  branch: string,
) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`base-branch:${repositoryId}:${branch}`}))`,
  );
}
