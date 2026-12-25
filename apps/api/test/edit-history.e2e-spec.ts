import type { INestApplication } from '@nestjs/common';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { and, asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ContentRevisionDTO } from '../src/resources/content-edits/dto/content-edit.dto.js';
import { DATABASE_URL, hasBackends, signUp, startApp } from './harness.js';
import { whileHeld } from './held-lock.js';

type Account = Awaited<ReturnType<typeof signUp>>;

/** What an edit replaced: kept as a revision, handed to webhook receivers as `changes`, and read back through GraphQL. */
describe.skipIf(!hasBackends)('edit history', () => {
  let app: INestApplication;
  let db: Database;
  let pool: Pool;
  let owner: Account;
  /** Can write to the repository, but is no admin. */
  let other: Account;
  let repositoryId: string;
  const ownerName = `edithist${Date.now()}`;
  const otherName = `${ownerName}w`;
  const repo = 'history';
  const api = () => request(app.getHttpServer());
  const at = (suffix = '') => `/api/repositories/${ownerName}/${repo}${suffix}`;
  const edit = (
    method: 'post' | 'patch',
    path: string,
    body: object,
    as = owner,
  ) => api()[method](at(path)).set('cookie', as.cookie).send(body);
  const v3 = (method: 'get', path: string) =>
    api()
      [method](`/api/v3/repos/${ownerName}/${repo}${path}`)
      .set('authorization', `token ${owner.key}`);
  const openIssue = async (title: string, body: string): Promise<number> =>
    (await edit('post', '/issues', { title, body }).expect(201)).body.number;
  const revisions = async (
    type: string,
    id: string,
    as: Account | null = owner,
  ): Promise<ContentRevisionDTO[]> =>
    (
      await api()
        .get(at(`/revisions/${type}/${id}`))
        .set('cookie', as?.cookie ?? '')
        .expect(200)
    ).body.revisions;
  const graphqlIssue = async (number: number) => {
    const { body } = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({
        query: `{ repository(owner: "${ownerName}", name: "${repo}") { issue(number: ${number}) {
          lastEditedAt includesCreatedEdit editor { login }
          userContentEdits(first: 10) { totalCount nodes { diff editor { login } } }
        } } }`,
      })
      .expect(200);
    expect(body.errors).toBeUndefined();
    return body.data.repository.issue;
  };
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
    other = await signUp(app, otherName);
    await api()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: repo, visibility: 'public' })
      .expect(201);
    [{ id: repositoryId }] = await db
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .where(eq(schema.repository.ownerId, owner.userId));
    await db.insert(schema.repositoryCollaborator).values({
      repositoryId,
      userId: other.userId,
      role: 'write',
      acceptedAt: new Date(),
    });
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
      {
        title: { from: 'Bell', to: 'Bell count' },
        body: { from: 'rings', to: 'rings twice' },
      },
      { body: { from: 'rings twice', to: null } },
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
      { body: { from: 'first words', to: 'better words' } },
    ]);
    expect(await revisionsOf('label', label.id)).toEqual([{ name: 'bug' }]);
    expect(await eventsOf('label.edited')).toEqual([
      { name: { from: 'bug', to: 'defect' } },
    ]);
  });

  it('records a repository edit, and the old name on a rename', async () => {
    await edit('patch', '', { description: 'History' }).expect(200);
    expect(await revisionsOf('repository', repositoryId)).toEqual([
      { description: null },
    ]);
    expect(await eventsOf('repository.edited')).toEqual([
      { description: { from: null, to: 'History' } },
    ]);
    await edit('patch', '', { name: 'History' }).expect(200);
    expect((await eventsOf('repository.edited')).at(-1)).toEqual({
      name: { from: repo, to: 'History' },
    });
  });

  it('lists every version through GraphQL as GitHub does, newest first and ending with the original', async () => {
    const number = await openIssue('Graph', 'v1');
    await edit('patch', `/issues/${number}`, { body: 'v2' }, other).expect(200);
    await edit('patch', `/issues/${number}`, { body: 'v3' }).expect(200);
    // a rename is a timeline event, not an edit of the text
    await edit('patch', `/issues/${number}`, { title: 'Renamed' }).expect(200);
    expect(await graphqlIssue(number)).toEqual({
      lastEditedAt: expect.any(String),
      includesCreatedEdit: true,
      editor: { login: ownerName },
      userContentEdits: {
        totalCount: 3,
        nodes: [
          { diff: 'v3', editor: { login: ownerName } },
          { diff: 'v2', editor: { login: otherName } },
          { diff: 'v1', editor: { login: ownerName } },
        ],
      },
    });
    const { body } = await v3('get', `/issues/${number}`).expect(200);
    expect(body).toMatchObject({
      last_edited_at: expect.any(String),
      editor: { login: ownerName },
    });
  });

  it('shows nothing edited on something only renamed', async () => {
    const number = await openIssue('Fresh', 'as written');
    await edit('patch', `/issues/${number}`, { title: 'Fresher' }).expect(200);
    expect(await graphqlIssue(number)).toEqual({
      lastEditedAt: null,
      includesCreatedEdit: false,
      editor: null,
      userContentEdits: { totalCount: 0, nodes: [] },
    });
    const { body } = await v3('get', `/issues/${number}`).expect(200);
    expect(body).toMatchObject({ last_edited_at: null, editor: null });
    const issue = await api()
      .get(at(`/issues/${number}`))
      .expect(200);
    expect(issue.body.lastEdit).toBeNull();
    expect(await revisions('issue', issue.body.id)).toEqual([]);
  });

  it('gives each version to whoever wrote it and lets only them or an admin delete it', async () => {
    const number = await openIssue('Secrets', 'fine');
    await edit('patch', `/issues/${number}`, { body: 'key=hunter2' }, other);
    await edit('patch', `/issues/${number}`, { body: 'key removed' });
    await edit('patch', `/issues/${number}`, { body: 'all good' }, other);
    const { body: issue } = await api().get(at(`/issues/${number}`));
    expect(issue.lastEdit).toEqual({
      editedAt: expect.any(String),
      editorUsername: otherName,
      editorName: 'E2E',
    });

    const seen = await revisions('issue', issue.id, other);
    expect(
      seen.map(({ body, editorUsername, viewerCanDelete }) => [
        body,
        editorUsername,
        viewerCanDelete,
      ]),
    ).toEqual([
      // the current text is edited, not deleted
      ['all good', otherName, false],
      ['key removed', ownerName, false],
      ['key=hunter2', otherName, true],
      ['fine', ownerName, false],
    ]);
    expect(
      (await revisions('issue', issue.id)).map((r) => r.viewerCanDelete),
    ).toEqual([false, true, true, true]);
    expect(
      (await revisions('issue', issue.id, null)).map((r) => r.viewerCanDelete),
    ).toEqual([false, false, false, false]);

    const remove = (id: string, as: Account) =>
      api()
        .delete(at(`/revisions/${id}`))
        .set('cookie', as.cookie);
    await remove(seen[1].id!, other).expect(403);
    await remove('cedit_nowhere', owner).expect(404);
    await remove(seen[2].id!, other).expect(200);
    await remove(seen[3].id!, owner).expect(200);

    const after = await revisions('issue', issue.id);
    expect(after.map(({ body }) => body)).toEqual([
      'all good',
      'key removed',
      null,
      null,
    ]);
    expect(after[2]).toMatchObject({
      editorUsername: otherName,
      deletedAt: expect.any(String),
      deletedByUsername: otherName,
      viewerCanDelete: false,
    });
    expect(JSON.stringify(await revisionsOf('issue', issue.id))).not.toContain(
      'hunter2',
    );
    // still edited, though what it said is gone
    expect((await graphqlIssue(number)).userContentEdits.totalCount).toBe(4);
  });

  it('reads its own write when one request edits twice', async () => {
    const number = await openIssue('Twice', 'A');
    const { body: issue } = await v3('get', `/issues/${number}`).expect(200);
    const update = (alias: string, text: string) =>
      `${alias}: updateIssue(input: { id: "${issue.node_id}", body: "${text}" }) { issue { userContentEdits(first: 5) { nodes { diff } } } }`;
    const { body } = await api()
      .post('/api/graphql')
      .set('authorization', `token ${owner.key}`)
      .send({ query: `mutation { ${update('b', 'B')} ${update('c', 'C')} }` })
      .expect(200);
    const texts = (alias: string) =>
      body.data[alias].issue.userContentEdits.nodes.map(
        (edit: { diff: string }) => edit.diff,
      );
    expect(texts('b')).toEqual(['B', 'A']);
    expect(texts('c')).toEqual(['C', 'B', 'A']);
  });

  it('forgets an edit still in flight when its label is deleted', async () => {
    const { body: label } = await edit('post', '/labels', {
      name: 'racing',
      color: 'ff0000',
    }).expect(201);
    await whileHeld(db, {
      hold: (tx) =>
        tx
          .update(schema.label)
          .set({ name: 'raced' })
          .where(eq(schema.label.id, label.id)),
      request: async () => {
        await api()
          .delete(at(`/labels/${label.id}`))
          .set('cookie', owner.cookie)
          .expect(200);
      },
      finish: (tx) =>
        tx.insert(schema.contentEdit).values({
          repositoryId,
          targetType: 'label',
          targetId: label.id,
          changes: { name: 'racing' },
        }),
    });
    expect(await revisionsOf('label', label.id)).toEqual([]);
  });

  it('forgets an edit still in flight when its release is deleted', async () => {
    const [release] = await db
      .insert(schema.release)
      .values({
        repositoryId,
        tagName: 'v1',
        name: 'One',
        authorId: owner.userId,
      })
      .returning({ id: schema.release.id });
    await whileHeld(db, {
      hold: (tx) =>
        tx
          .update(schema.release)
          .set({ name: 'Two' })
          .where(eq(schema.release.id, release.id)),
      request: async () => {
        const { status } = await api()
          .delete(at(`/releases/${release.id}`))
          .set('cookie', owner.cookie);
        expect(status).toBeLessThan(300);
      },
      finish: (tx) =>
        tx.insert(schema.contentEdit).values({
          repositoryId,
          targetType: 'release',
          targetId: release.id,
          changes: { name: 'One' },
        }),
    });
    expect(await revisionsOf('release', release.id)).toEqual([]);
  });

  it('records two edits at once one after the other', async () => {
    const number = await openIssue('Race', 'start');
    await Promise.all(
      ['a', 'b', 'c', 'd'].map((body) =>
        edit('patch', `/issues/${number}`, { body }).expect(200),
      ),
    );
    const { body: issue } = await api().get(at(`/issues/${number}`));
    const texts = (await revisions('issue', issue.id)).map((r) => r.body);
    expect(texts[0]).toBe(issue.body);
    expect(texts.at(-1)).toBe('start');
    expect([...texts].sort()).toEqual(['a', 'b', 'c', 'd', 'start']);
  });

  it('forgets the history of what is deleted', async () => {
    const number = await openIssue('Gone', 'one');
    const { body: issue } = await api().get(at(`/issues/${number}`));
    await edit('patch', `/issues/${number}`, { body: 'two' }).expect(200);
    const comments: string[] = [];
    for (const text of ['kept', 'dropped']) {
      const { body } = await edit('post', `/issues/${number}/comments`, {
        body: text,
      }).expect(201);
      await edit('patch', `/issues/${number}/comments/${body.id}`, {
        body: `${text} edited`,
      }).expect(200);
      comments.push(body.id);
    }
    const remove = (path: string) =>
      api().delete(at(path)).set('cookie', owner.cookie).expect(200);
    await remove(`/issues/${number}/comments/${comments[1]}`);
    expect(await revisionsOf('issue_comment', comments[1])).toEqual([]);
    expect(await revisionsOf('issue_comment', comments[0])).toHaveLength(1);
    await remove(`/issues/${number}`);
    expect(await revisionsOf('issue_comment', comments[0])).toEqual([]);
    expect(await revisionsOf('issue', issue.id)).toEqual([]);
  });

  it('hides the history of a private repository, and of another repository', async () => {
    const number = await openIssue('Private', 'one');
    const { body: issue } = await api().get(at(`/issues/${number}`));
    await edit('patch', `/issues/${number}`, { body: 'two' }).expect(200);
    await api()
      .post('/api/repositories')
      .set('cookie', other.cookie)
      .send({ name: 'elsewhere', visibility: 'public' })
      .expect(201);
    const elsewhere = `/api/repositories/${otherName}/elsewhere/revisions`;
    const listed = await api()
      .get(`${elsewhere}/issue/${issue.id}`)
      .set('cookie', other.cookie)
      .expect(200);
    expect(listed.body.revisions).toEqual([]);
    const stranger = await signUp(app, `${ownerName}s`);
    const [, first] = await revisions('issue', issue.id);
    await api()
      .delete(`${elsewhere}/${first.id}`)
      .set('cookie', other.cookie)
      .expect(404);
    await api()
      .get(at(`/revisions/label/${issue.id}`))
      .expect(400);

    await edit('patch', '', { visibility: 'private' }).expect(200);
    await api()
      .get(at(`/revisions/issue/${issue.id}`))
      .expect(401);
    await api()
      .get(at(`/revisions/issue/${issue.id}`))
      .set('cookie', stranger.cookie)
      .expect(404);
    await edit('patch', '', { visibility: 'public' }).expect(200);
  });

  it('lets a writer tick a task in a comment someone else wrote, and nothing more', async () => {
    const number = await openIssue('Tasks', 'x');
    const body = '<!-- bot -->\n- [ ] Trigger review';
    const ticked = '<!-- bot -->\n- [x] Trigger review';
    const { id } = (
      await edit('post', `/issues/${number}/comments`, { body }).expect(201)
    ).body;
    const path = `/issues/${number}/comments/${id}`;
    const reader = await signUp(app, `${ownerName}r`);

    await edit('patch', path, { body: ticked }, reader).expect(403);
    await edit('patch', path, { body: `${ticked} now` }, other).expect(403);
    const { body: updated } = await edit(
      'patch',
      path,
      { body: ticked },
      other,
    ).expect(200);
    expect(updated).toMatchObject({ body: ticked, authorUsername: ownerName });
    expect((await revisions('issue_comment', id))[0]).toMatchObject({
      editorUsername: otherName,
    });
  });
});
