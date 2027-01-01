import { type Database, schema } from '@ghost/db';
import { eq } from 'drizzle-orm';

import { isoTimestamp } from '../db/sql.js';

/** How the GitHub import that created a repository is going; undefined for one that was never imported. */
export async function importStatusOf(db: Database, repositoryId: string) {
  const [status] = await db
    .select({
      status: schema.repositoryImport.status,
      source: schema.repositoryImport.source,
      attempts: schema.repositoryImport.attempts,
      lastError: schema.repositoryImport.lastError,
      createdAt: isoTimestamp(schema.repositoryImport.createdAt),
      updatedAt: isoTimestamp(schema.repositoryImport.updatedAt),
    })
    .from(schema.repositoryImport)
    .where(eq(schema.repositoryImport.repositoryId, repositoryId));
  return status;
}
