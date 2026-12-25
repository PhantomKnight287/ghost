import path from 'node:path';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordEdit } from './record-edit.js';

const CONNECTION = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../../../packages/db/drizzle',
);
const EDITOR = 'user_record_edit_editor';

describe.skipIf(!CONNECTION)('recordEdit', () => {
  let db: Database;
  let pool: Pool;
  let repositoryId: string;

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION }));
    await migrate(db, { migrationsFolder: MIGRATIONS });
    await db.delete(schema.user).where(eq(schema.user.id, EDITOR));
    await db.insert(schema.user).values({
      id: EDITOR,
      name: 'Editor',
      email: 'record-edit@example.com',
      username: 'record-edit',
    });
    const [repository] = await db
      .insert(schema.repository)
      .values({
        name: 'edits',
        slug: 'edits',
        ownerId: EDITOR,
      })
      .returning();
    repositoryId = repository.id;
  });

  afterAll(async () => {
    await db.delete(schema.user).where(eq(schema.user.id, EDITOR));
    await pool.end();
  });

  const stored = () =>
    db
      .select()
      .from(schema.contentEdit)
      .where(eq(schema.contentEdit.repositoryId, repositoryId));

  it('stores the previous value of each changed field, once, and returns it as changes', async () => {
    const changes = await recordEdit(db, {
      repositoryId,
      targetType: 'issue',
      targetId: 'issue_a',
      editorId: EDITOR,
      before: { title: 'Old', body: 'same' },
      after: { title: 'New', body: 'same' },
    });
    expect(changes).toEqual({ title: { from: 'Old', to: 'New' } });
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      targetType: 'issue',
      targetId: 'issue_a',
      editorId: EDITOR,
      changes: { title: 'Old' },
      deletedAt: null,
    });
  });

  it('stores nothing, and returns null, when no field differs or the field was not sent', async () => {
    const changes = await recordEdit(db, {
      repositoryId,
      targetType: 'issue',
      targetId: 'issue_b',
      editorId: EDITOR,
      before: { title: 'Same', body: null },
      after: { title: 'Same', body: undefined },
    });
    expect(changes).toBeNull();
    expect(
      (await stored()).filter((row) => row.targetId === 'issue_b'),
    ).toHaveLength(0);
  });

  it('keeps a previous value of null', async () => {
    expect(
      await recordEdit(db, {
        repositoryId,
        targetType: 'issue',
        targetId: 'issue_c',
        editorId: null,
        before: { body: null },
        after: { body: 'now written' },
      }),
    ).toEqual({ body: { from: null, to: 'now written' } });
  });
});
