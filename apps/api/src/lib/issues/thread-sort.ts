import { schema } from '@ghost/db';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** The columns a list of issues or pull requests is paged by; `id` breaks ties, and is the listed row's own. */
export function threadSortKeys(
  sort: 'created' | 'updated' | 'comments',
  id: AnyPgColumn,
): Record<string, AnyPgColumn> {
  const { commentCount, createdAt, updatedAt } = schema.issue;
  if (sort === 'comments') return { commentCount, createdAt, id };
  return sort === 'updated' ? { updatedAt, id } : { createdAt, id };
}
