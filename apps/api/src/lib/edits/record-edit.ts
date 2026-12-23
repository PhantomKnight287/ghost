import { schema } from '@ghost/db';

import type { Executor } from '../db/executor.js';

export type EditChanges = Record<string, { from: unknown }>;

/** Stores what an edit replaced and returns it as the `changes` an edit event carries, or null when no field differs. Fields left undefined in `after` were not part of the edit. */
export async function recordEdit(
  tx: Executor,
  edit: {
    repositoryId: string;
    targetType: (typeof schema.contentEditTarget.enumValues)[number];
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
    changes: Object.fromEntries(
      fields.map((field) => [field, edit.before[field]]),
    ),
  });
  return Object.fromEntries(
    fields.map((field) => [field, { from: edit.before[field] }]),
  );
}
