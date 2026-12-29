import path from 'node:path';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ReferencesService } from './references.service.js';

const CONNECTION = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../../../packages/db/drizzle',
);
const OWNER = 'user_references_owner';
const FRIEND = 'user_references_friend';
const STRANGER = 'user_references_stranger';

// Needs a throwaway Postgres; the suite is skipped without one.
describe.skipIf(!CONNECTION)('referenced threads', () => {
  let db: Database;
  let pool: Pool;
  let service: ReferencesService;
  const cleanUp = () =>
    db
      .delete(schema.user)
      .where(inArray(schema.user.id, [OWNER, FRIEND, STRANGER]));
  const titles = async (references: string[], requesterId?: string) =>
    (await service.threads({ references, requesterId })).threads.map(
      ({ reference, title }) => `${reference} ${title}`,
    );

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION }));
    await migrate(db, { migrationsFolder: MIGRATIONS });
    service = new ReferencesService(db);
    await cleanUp();
    await db.insert(schema.user).values(
      [OWNER, FRIEND, STRANGER].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        username: id.replace('user_', '').replace('_', '-'),
      })),
    );
    const [open, secret] = await db
      .insert(schema.repository)
      .values(
        (['public', 'private'] as const).map((visibility) => ({
          name: visibility,
          slug: visibility,
          ownerId: OWNER,
          visibility,
        })),
      )
      .returning({ id: schema.repository.id });
    await db.insert(schema.repositoryCollaborator).values({
      repositoryId: secret.id,
      userId: FRIEND,
      role: 'read',
      acceptedAt: new Date(),
    });
    await db.insert(schema.repositoryRedirect).values([
      { ownerName: 'references-owner', slug: 'old', repositoryId: open.id },
      // Taken by the private repository since, so it no longer leads to the public one.
      { ownerName: 'references-owner', slug: 'private', repositoryId: open.id },
    ]);
    const issues = await db
      .insert(schema.issue)
      .values(
        [
          { repositoryId: open.id, number: 1, title: 'Bug', state: 'closed' },
          {
            repositoryId: open.id,
            number: 2,
            title: 'Draft',
            isPullRequest: true,
          },
          {
            repositoryId: open.id,
            number: 3,
            title: 'Landed',
            isPullRequest: true,
            state: 'closed',
          },
          { repositoryId: secret.id, number: 1, title: 'Secret' },
        ].map((issue) => ({
          ...issue,
          authorId: OWNER,
        })) as (typeof schema.issue.$inferInsert)[],
      )
      .returning({ id: schema.issue.id, title: schema.issue.title });
    const idOf = (title: string) =>
      issues.find((issue) => issue.title === title)!.id;
    const branches = {
      baseRepositoryId: open.id,
      headRepositoryId: open.id,
      baseRef: 'main',
      baseSha: 'a',
      headSha: 'b',
    };
    await db.insert(schema.pullRequest).values([
      { ...branches, issueId: idOf('Draft'), headRef: 'draft', draft: true },
      {
        ...branches,
        issueId: idOf('Landed'),
        headRef: 'done',
        state: 'merged',
      },
    ]);
  });

  afterAll(async () => {
    await cleanUp();
    await pool?.end();
  });

  it('answers the title, kind and state of each, under the spelling asked for', async () => {
    const { threads } = await service.threads({
      references: [
        'References-Owner/PUBLIC#1',
        'references-owner/public#2',
        'references-owner/public#3',
      ],
    });
    expect(threads).toEqual([
      {
        reference: 'References-Owner/PUBLIC#1',
        title: 'Bug',
        state: 'closed',
        isDraft: false,
        isPullRequest: false,
      },
      {
        reference: 'references-owner/public#2',
        title: 'Draft',
        state: 'open',
        isDraft: true,
        isPullRequest: true,
      },
      {
        reference: 'references-owner/public#3',
        title: 'Landed',
        state: 'merged',
        isDraft: false,
        isPullRequest: true,
      },
    ]);
  });

  it('leaves out one the reader cannot see exactly as one that does not exist', async () => {
    const hidden = ['references-owner/private#1'];
    const absent = ['references-owner/private#99', 'references-owner/none#1'];
    for (const reader of [undefined, STRANGER]) {
      expect(await titles(hidden, reader)).toEqual([]);
      expect(await titles(absent, reader)).toEqual([]);
    }
    for (const reader of [OWNER, FRIEND])
      expect(await titles([...hidden, ...absent], reader)).toEqual([
        'references-owner/private#1 Secret',
      ]);
  });

  it('finds a repository by its old name until another takes it', async () => {
    expect(
      await titles(['references-owner/old#1', 'references-owner/private#3']),
    ).toEqual(['references-owner/old#1 Bug']);
  });

  it('leaves out a number no issue can have', async () => {
    expect(await titles(['references-owner/public#9999999999'])).toEqual([]);
  });
});
