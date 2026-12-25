import path from 'node:path';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { eq, inArray } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import type { PullRefsService } from '../../services/git/pull-refs/pull-refs.service.js';
import type { MergedPullReferencesService } from '../../services/issues/merged-pull-references.service.js';
import { IssueReferencesService } from '../../services/issues/issue-references.service.js';
import type { PullRequestRangesService } from '../../services/pull-requests/pull-request-ranges.service.js';
import { UsersService } from '../../services/users/users.service.js';
import { IssuesService } from './issues.service.js';

const CONNECTION = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../../../packages/db/drizzle',
);

const OWNER = 'user_timeline_owner';
const STRANGER = 'user_timeline_stranger';

/** What GitHub's timeline views need from Ghost's own timeline. */
describe.skipIf(!CONNECTION)('the timeline GitHub views translate', () => {
  let db: Database;
  let pool: Pool;
  let issues: IssuesService;
  let repository: typeof schema.repository.$inferSelect;
  let secret: typeof schema.repository.$inferSelect;

  const open = (
    repo: typeof schema.repository.$inferSelect,
    title: string,
    isPullRequest = false,
  ) =>
    issues.open(
      { repository: repo, title, body: null, authorId: OWNER, isPullRequest },
      async () => {},
    );
  const ref = (number: number, requesterId?: string) => ({
    username: 'timeline-owner',
    repo: 'app',
    number,
    requesterId,
  });
  const eventsOf = async (number: number, requesterId?: string) =>
    (await issues.getTimeline(ref(number, requesterId))).timeline.filter(
      (item) => item.kind === 'event',
    );

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION }));
    await migrate(db, { migrationsFolder: MIGRATIONS });
    issues = new IssuesService(
      db,
      new UsersService(db),
      new RepositoryAccessService(db),
      new IssueReferencesService(db),
      { atClose: async () => null } as unknown as PullRequestRangesService,
      {} as PullRefsService,
      { close: async () => {} } as unknown as MergedPullReferencesService,
    );
  });

  beforeEach(async () => {
    await db
      .delete(schema.user)
      .where(inArray(schema.user.id, [OWNER, STRANGER]));
    await db.insert(schema.user).values([
      {
        id: OWNER,
        name: 'Owner',
        email: 'timeline-owner@example.com',
        username: 'timeline-owner',
      },
      {
        id: STRANGER,
        name: 'Stranger',
        email: 'timeline-stranger@example.com',
        username: 'timeline-stranger',
      },
    ]);
    [repository, secret] = await db
      .insert(schema.repository)
      .values([
        { name: 'app', slug: 'app', ownerId: OWNER, visibility: 'public' },
        { name: 'secret', slug: 'secret', ownerId: OWNER },
      ])
      .returning();
  });

  afterAll(async () => {
    await db
      .delete(schema.user)
      .where(inArray(schema.user.id, [OWNER, STRANGER]));
    await pool?.end();
  });

  it("gives each event its numeric id and its actor's id", async () => {
    const issue = await open(repository, 'an issue');
    const [opened] = await eventsOf(issue.number);
    expect(opened).toMatchObject({
      numericId: expect.any(Number),
      event: { type: 'opened', actorId: OWNER },
    });
  });

  it('marks a closed event whose source the reader cannot read', async () => {
    const issue = await open(repository, 'closed from elsewhere');
    const closer = await open(secret, 'a private fix', true);
    await db.insert(schema.issueEvent).values({
      issueId: issue.id,
      actorId: OWNER,
      type: 'closed',
      sourceIssueId: closer.id,
    });

    const closedFor = async (requesterId?: string) =>
      (await eventsOf(issue.number, requesterId)).find(
        (item) => item.event.type === 'closed',
      )!;
    expect((await closedFor()).event).toMatchObject({
      sourceIssueId: closer.id,
      sourceReadable: false,
    });
    expect((await closedFor(STRANGER)).event.sourceReadable).toBe(false);
    expect((await closedFor(OWNER)).event.sourceReadable).toBe(true);
  });

  it("lists the repository's events newest first, with their issue numbers", async () => {
    const first = await open(repository, 'first');
    const second = await open(repository, 'second');
    const { events, issueNumbers } = await issues.listRepositoryEvents({
      username: 'timeline-owner',
      repo: 'app',
      page: 1,
      perPage: 10,
    });
    expect(events.map((item) => issueNumbers.get(item.event.issueId))).toEqual([
      second.number,
      first.number,
    ]);
    await expect(
      issues.listRepositoryEvents({
        username: 'timeline-owner',
        repo: 'secret',
        requesterId: STRANGER,
        page: 1,
        perPage: 10,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('reads one event by its numeric id, and 404s one from another repository or none at all', async () => {
    const issue = await open(repository, 'one event');
    const [opened] = await eventsOf(issue.number);
    const read = await issues.getEvent({
      username: 'timeline-owner',
      repo: 'app',
      numericId: opened!.numericId,
    });
    expect(read).toMatchObject({
      issueNumber: issue.number,
      event: { numericId: opened!.numericId, event: { type: 'opened' } },
    });

    const elsewhere = await open(secret, 'private');
    const [hidden] = await db
      .select({ numericId: schema.issueEvent.numericId })
      .from(schema.issueEvent)
      .where(eq(schema.issueEvent.issueId, elsewhere.id));
    await expect(
      issues.getEvent({
        username: 'timeline-owner',
        repo: 'app',
        numericId: hidden!.numericId,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      issues.getEvent({
        username: 'timeline-owner',
        repo: 'app',
        numericId: 2 ** 31 - 1,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
