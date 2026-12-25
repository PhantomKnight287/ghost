import { schema } from '@ghost/db';
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  type SQL,
  sql,
} from 'drizzle-orm';
import { type AnyPgColumn, alias } from 'drizzle-orm/pg-core';

import type { Executor } from '../db/executor.js';
import { isoTimestamp } from '../db/sql.js';

export type ContentEditTarget =
  (typeof schema.contentEditTarget.enumValues)[number];

/** Who last edited a body and when, which is what "edited" shows; null for a body never edited. */
export type LastEdit = {
  editedAt: string;
  editorUsername: string | null;
  editorName: string | null;
};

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
  const query = sql`(select json_build_object('editedAt', ${isoTimestamp(lastEdit.editedAt)}, 'editorUsername', ${lastEditor.username}, 'editorName', ${lastEditor.name}) from ${schema.contentEdit} ${lastEdit} left join ${schema.user} ${lastEditor} on ${lastEditor.id} = ${lastEdit.editorId} where ${lastEdit.targetType} = ${targetType} and ${lastEdit.targetId} = ${id} and ${lastEdit.changes} ? 'body' order by ${lastEdit.editedAt} desc, ${lastEdit.id} desc limit 1)`;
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

// Nested one level, so a select from this table alone keeps the columns qualified, as `lastBodyEditOf` does.
const currentBody = sql`case ${schema.contentEdit.targetType} when 'issue' then (select ${schema.issue.body} from ${schema.issue} where ${schema.issue.id} = ${schema.contentEdit.targetId}) when 'issue_comment' then (select ${schema.issueComment.body} from ${schema.issueComment} where ${schema.issueComment.id} = ${schema.contentEdit.targetId}) when 'review' then (select ${schema.pullRequestReview.body} from ${schema.pullRequestReview} where ${schema.pullRequestReview.id} = ${schema.contentEdit.targetId}) when 'review_comment' then (select ${schema.pullRequestReviewComment.body} from ${schema.pullRequestReviewComment} where ${schema.pullRequestReviewComment.id} = ${schema.contentEdit.targetId}) end`;

/** An edit with its target's text as it stands. One statement reads both, so an edit landing in between cannot pair new text with an older edit's author. */
export const bodyEditColumns = {
  ...getTableColumns(schema.contentEdit),
  currentBody: sql<string | null>`${currentBody}`,
};

export type BodyEdit = typeof schema.contentEdit.$inferSelect & {
  currentBody: string | null;
};

/** Every version a body has had, newest first and ending with the original. An edit stores the text it replaced, so a version's text is on the edit that came after it: `revisionId`, null for the current text, which cannot be deleted. `editId` is the edit that wrote it, null for the original. */
export function bodyVersions(
  /** Body edits only, newest first. */
  edits: Pick<
    BodyEdit,
    | 'id'
    | 'changes'
    | 'editorId'
    | 'editedAt'
    | 'deletedAt'
    | 'deletedById'
    | 'currentBody'
  >[],
  original: { authorId: string | null; createdAt: Date },
) {
  if (edits.length === 0) return [];
  return [null, ...edits].map((holder, index) => {
    const writer = edits[index];
    return {
      revisionId: holder?.id ?? null,
      editId: writer?.id ?? null,
      body: holder?.deletedAt
        ? null
        : ((holder
            ? (holder.changes.body as string | null)
            : edits[0].currentBody) ?? ''),
      editorId: writer ? writer.editorId : original.authorId,
      editedAt: writer?.editedAt ?? original.createdAt,
      // GitHub keeps the original from the first edit on, and dates its record then
      recordedAt: (writer ?? edits.at(-1)!).editedAt,
      deletedAt: holder?.deletedAt ?? null,
      deletedById: holder?.deletedById ?? null,
    };
  });
}
