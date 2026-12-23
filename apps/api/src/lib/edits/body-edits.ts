import { schema } from '@ghost/db';
import { and, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { type AnyPgColumn, alias } from 'drizzle-orm/pg-core';

import type { Executor } from '../db/executor.js';
import { isoTimestamp } from '../db/sql.js';

export type ContentEditTarget =
  (typeof schema.contentEditTarget.enumValues)[number];

/** Who last edited a body and when, which is what "edited" shows; null for a body never edited. */
export type LastEdit = { editedAt: string; editorUsername: string | null };

const lastEdit = alias(schema.contentEdit, 'last_edit');
const lastEditor = alias(schema.user, 'last_editor');

/** Only body edits have a history, as on GitHub: a rename or a retarget is a timeline event. */
export const editsBody = sql`${schema.contentEdit.changes} ? 'body'`;

/** Newest first; the id settles edits made in the same instant. */
export const newestEditFirst = [
  desc(schema.contentEdit.editedAt),
  desc(schema.contentEdit.id),
];

/** The last body edit of the target `id` names, a scalar subquery, so no select needs another join. Nested one level, so a select from a single table keeps the columns qualified. */
export function lastBodyEditOf(
  targetType: ContentEditTarget,
  id: AnyPgColumn,
): SQL<LastEdit | null> {
  const query = sql`(select json_build_object('editedAt', ${isoTimestamp(lastEdit.editedAt)}, 'editorUsername', ${lastEditor.username}) from ${schema.contentEdit} ${lastEdit} left join ${schema.user} ${lastEditor} on ${lastEditor.id} = ${lastEdit.editorId} where ${lastEdit.targetType} = ${targetType} and ${lastEdit.targetId} = ${id} and ${lastEdit.changes} ? 'body' order by ${lastEdit.editedAt} desc, ${lastEdit.id} desc limit 1)`;
  return sql<LastEdit | null>`${query}`;
}

/** Drops the history of targets being deleted, which no foreign key does. `ids` may be a subquery, read before the targets go. */
export async function forgetEdits(
  tx: Executor,
  targetType: ContentEditTarget,
  ids: string[] | SQL,
) {
  await tx
    .delete(schema.contentEdit)
    .where(
      and(
        eq(schema.contentEdit.targetType, targetType),
        Array.isArray(ids)
          ? inArray(schema.contentEdit.targetId, ids)
          : sql`${schema.contentEdit.targetId} in ${ids}`,
      ),
    );
}

type StoredEdit = Pick<
  typeof schema.contentEdit.$inferSelect,
  'id' | 'changes' | 'editorId' | 'editedAt' | 'deletedAt' | 'deletedById'
>;

/** Every version a body has had, newest first and ending with the original. An edit stores the text it replaced, so a version's text is on the edit that came after it: `revisionId`, null for the current text, which cannot be deleted. `editId` is the edit that wrote it, null for the original. */
export function bodyVersions(
  /** Body edits only, newest first. */
  edits: StoredEdit[],
  current: { body: string | null; authorId: string | null; createdAt: Date },
) {
  if (edits.length === 0) return [];
  return [null, ...edits].map((holder, index) => {
    const writer = edits[index];
    return {
      revisionId: holder?.id ?? null,
      editId: writer?.id ?? null,
      body: holder?.deletedAt
        ? null
        : ((holder ? (holder.changes.body as string | null) : current.body) ??
          ''),
      editorId: writer ? writer.editorId : current.authorId,
      editedAt: writer?.editedAt ?? current.createdAt,
      deletedAt: holder?.deletedAt ?? null,
      deletedById: holder?.deletedById ?? null,
    };
  });
}
