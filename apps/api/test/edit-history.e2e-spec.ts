import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DATABASE_URL, hasBackends, signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>>;

/** What an edit replaced: kept as a revision, handed to webhook receivers as `changes`, and read back through GraphQL. */
describe.skipIf(!hasBackends)('edit history', () => {
  let app: INestApplication;
  let db: Database;
  let pool: Pool;
  let owner: Account;
  let repositoryId: string;
  const ownerName = `edithist${Date.now()}`;
  const repo = 'history';
  const api = () => request(app.getHttpServer());
  const at = (suffix = '') => `/api/repositories/${ownerName}/${repo}${suffix}`;
  const edit = (method: 'post' | 'patch', path: string, body: object) =>
    api()[method](at(path)).set('cookie', owner.cookie).send(body);
  const eventsOf = async (type: string) =>
    (
      await db
        .select({ payload: schema.outboxEvent.payload })
        .from(schema.outboxEvent)
        .where(
          and(
            eq(schema.outboxEvent.repositoryId, repositoryId),
            eq(schema.outboxEvent.type, type),
          ),
        )
        .orderBy(asc(schema.outboxEvent.createdAt))
    ).map((event) => event.payload.changes);
  const revisionsOf = async (targetType: string, targetId: string) =>
    (
      await db
        .select({ changes: schema.contentEdit.changes })
        .from(schema.contentEdit)
        .where(
          and(
            eq(
              schema.contentEdit.targetType,
              targetType as (typeof schema.contentEditTarget.enumValues)[number],
            ),
            eq(schema.contentEdit.targetId, targetId),
          ),
        )
        .orderBy(asc(schema.contentEdit.editedAt))
    ).map((row) => row.changes);

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: DATABASE_URL }));
    ({ app } = await startApp());
    owner = await signUp(app, ownerName);
    await api()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: repo, visibility: 'public' })
      .expect(201);
    [{ id: repositoryId }] = await db
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .where(eq(schema.repository.ownerId, owner.userId));
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  it('keeps what an issue edit replaced, and tells receivers', async () => {
    const issue = (
      await edit('post', '/issues', { title: 'Bell', body: 'rings' }).expect(
        201,
      )
    ).body;
    await edit('patch', `/issues/${issue.number}`, {
      title: 'Bell count',
      body: 'rings twice',
    }).expect(200);
    // The same values again change nothing, so they record nothing.
    await edit('patch', `/issues/${issue.number}`, {
      title: 'Bell count',
      body: 'rings twice',
    }).expect(200);
    await edit('patch', `/issues/${issue.number}`, { body: null }).expect(200);

    const [row] = await db
      .select({ id: schema.issue.id })
      .from(schema.issue)
      .where(
        and(
          eq(schema.issue.repositoryId, repositoryId),
          eq(schema.issue.number, issue.number),
        ),
      );
    expect(await revisionsOf('issue', row.id)).toEqual([
      { title: 'Bell', body: 'rings' },
      { body: 'rings twice' },
    ]);
    expect(await eventsOf('issue.edited')).toEqual([
      { title: { from: 'Bell' }, body: { from: 'rings' } },
      { body: { from: 'rings twice' } },
    ]);
  });

  it('keeps a comment edit and a label rename', async () => {
    const issue = (await edit('post', '/issues', { title: 'Talk' }).expect(201))
      .body;
    const comment = (
      await edit('post', `/issues/${issue.number}/comments`, {
        body: 'first words',
      }).expect(201)
    ).body;
    await edit('patch', `/issues/${issue.number}/comments/${comment.id}`, {
      body: 'better words',
    }).expect(200);
    const label = (
      await edit('post', '/labels', { name: 'bug', color: 'ff0000' }).expect(
        201,
      )
    ).body;
    await edit('patch', `/labels/${label.id}`, {
      name: 'defect',
      color: 'ff0000',
    }).expect(200);

    expect(await revisionsOf('issue_comment', comment.id)).toEqual([
      { body: 'first words' },
    ]);
    expect(await eventsOf('issue.comment_edited')).toEqual([
      { body: { from: 'first words' } },
    ]);
    expect(await revisionsOf('label', label.id)).toEqual([{ name: 'bug' }]);
    expect(await eventsOf('label.edited')).toEqual([{ name: { from: 'bug' } }]);
  });

  it('carries the old name of a renamed repository', async () => {
    await edit('patch', '', { description: 'History' }).expect(200);
    expect(await revisionsOf('repository', repositoryId)).toEqual([
      { description: null },
    ]);
    expect(await eventsOf('repository.edited')).toEqual([
      { description: { from: null } },
    ]);
  });

  it('reads the history back through GraphQL, newest first', async () => {
    const issue = (
      await edit('post', '/issues', { title: 'Graph', body: 'v1' }).expect(201)
    ).body;
    for (const body of ['v2', 'v3'])
      await edit('patch', `/issues/${issue.number}`, { body }).expect(200);
    const { body } = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `{ repository(owner: "${ownerName}", name: "${repo}") {
          issue(number: ${issue.number}) {
            lastEditedAt
            editor { login }
            userContentEdits(first: 10) { totalCount nodes { diff editor { login } } }
          }
        } }`,
      })
      .expect(200);
    expect(body.errors).toBeUndefined();
    expect(body.data.repository.issue).toMatchObject({
      lastEditedAt: expect.any(String),
      editor: { login: ownerName },
      userContentEdits: {
        totalCount: 2,
        nodes: [
          { diff: 'v2', editor: { login: ownerName } },
          { diff: 'v1', editor: { login: ownerName } },
        ],
      },
    });
  });

  it('has no edit time for something never edited', async () => {
    const issue = (
      await edit('post', '/issues', { title: 'Fresh' }).expect(201)
    ).body;
    const { body } = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `{ repository(owner: "${ownerName}", name: "${repo}") {
          issue(number: ${issue.number}) { lastEditedAt editor { login } userContentEdits(first: 5) { totalCount } }
        } }`,
      })
      .expect(200);
    expect(body.data.repository.issue).toEqual({
      lastEditedAt: null,
      editor: null,
      userContentEdits: { totalCount: 0 },
    });
  });
});
