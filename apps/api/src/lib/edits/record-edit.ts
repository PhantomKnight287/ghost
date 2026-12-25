import { schema } from '@ghost/db';
import { sql } from 'drizzle-orm';

import type { Executor } from '../db/executor.js';
import type { ContentEditTarget } from './body-edits.js';

/** GitHub's `changes`, with `to` beside its `from`: whoever reads the event later sees the object as it is then, which may be another edit further on. */
export type EditChanges = Record<string, FieldChange>;

export type FieldChange = { from: unknown; to: unknown };

/** Stores what an edit replaced and returns it as the `changes` an edit event carries, or null when no field differs. Fields left undefined in `after` were not part of the edit. `before` must be read under a lock, or two edits at once would record the same previous value. */
export async function recordEdit(
  tx: Executor,
  edit: {
    repositoryId: string;
    targetType: ContentEditTarget;
    targetId: string;
    editorId: string | null;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  },
): Promise<EditChanges | null> {
  const fields = Object.keys(edit.after).filter(
    (field) =>
      edit.after[field] !== undefined &&
      edit.after[field] !== edit.before[field],
  );
  if (fields.length === 0) return null;
  await tx.insert(schema.contentEdit).values({
    repositoryId: edit.repositoryId,
    targetType: edit.targetType,
    targetId: edit.targetId,
    editorId: edit.editorId,
    // now() is when the transaction began, which for an edit that waited on another's lock is before the edit it follows
    editedAt: sql`clock_timestamp()`,
    changes: Object.fromEntries(
      fields.map((field) => [field, edit.before[field]]),
    ),
  });
  return Object.fromEntries(
    fields.map((field) => [
      field,
      { from: edit.before[field], to: edit.after[field] },
    ]),
  );
}
