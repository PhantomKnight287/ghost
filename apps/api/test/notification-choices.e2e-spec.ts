import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { signUnsubscribeToken } from '../src/lib/notifications/unsubscribe-token.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

describe.skipIf(!hasBackends)('notification choices over HTTP', () => {
  let app: INestApplication;
  let owner: Account;
  let watcher: Account;
  const stamp = Date.now();
  const settings = '/api/notifications/settings';
  const db = () => app.get<Database>(DATABASE);

  /** The JSON answer to a signed-in request, once its status is what `status` expects. */
  async function call(
    who: Account,
    method: Method,
    path: string,
    body?: object,
    status = 200,
  ) {
    const response = await request(app.getHttpServer())
      [method](path)
      .set('cookie', who.cookie)
      .send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response.body;
  }

  const createRepository = async (
    who: Account,
    name: string,
    organization?: string,
  ) => {
    const { slug } = await call(
      who,
      'post',
      '/api/repositories',
      { name, visibility: 'public', organization },
      201,
    );
    return `/api/repositories/${organization ?? who.username}/${slug}`;
  };
  const levelOf = async (who: Account, repository: string) =>
    (await call(who, 'get', `${repository}/subscription`)).level;

  beforeAll(async () => {
    ({ app } = await startApp());
    const account = async (name: string) => {
      const username = `${name}${stamp}`;
      return { ...(await signUp(app, username)), username };
    };
    owner = await account('choiceowner');
    watcher = await account('choicewatcher');
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each([
    ['get', settings],
    ['patch', settings],
    ['get', `${settings}/addresses`],
    ['put', `${settings}/addresses/acme`],
  ] as const)('refuses %s %s without signing in', async (method, path) => {
    await request(app.getHttpServer())[method](path).send({}).expect(401);
  });

  it('reads the defaults, and changes only what it is given', async () => {
    const defaults = await call(watcher, 'get', settings);
    expect(defaults).toEqual({
      ...schema.defaultNotificationSettings,
    });
    // `settings` must not reach `PATCH /notifications/:id`
    const changed = { emailReasons: ['mentioned'], digest: 'daily' };
    expect(await call(watcher, 'patch', settings, changed)).toEqual({
      ...defaults,
      ...changed,
    });
    expect(await call(watcher, 'get', settings)).toMatchObject(changed);
    await call(watcher, 'patch', settings, defaults);
  });

  it.each([
    { emailReasons: ['nope'] },
    { emailReasons: ['mentioned', 'mentioned'] },
    { emailEvents: null },
    { digest: null },
    { digestHour: 24 },
    { digestHour: 7.5 },
    { quietStart: 22 },
    { quietStart: 5, quietEnd: 5 },
    { timeZone: 'Mars/Base' },
  ])('refuses the settings %j', async (body) => {
    await call(watcher, 'patch', settings, body, 400);
  });

  it('watches a repository, custom included', async () => {
    const repository = await createRepository(owner, 'watched');
    const path = `${repository}/subscription`;
    await call(
      owner,
      'post',
      `${repository}/labels`,
      { name: 'security', color: 'ff0000' },
      201,
    );

    expect(await call(watcher, 'get', path)).toEqual({
      level: 'participating',
      email: null,
      emailDefault: false,
      emailEvents: null,
      activities: null,
      labels: [],
    });
    const custom = {
      level: 'custom',
      email: true,
      emailEvents: ['opened'],
      activities: ['issues', 'releases'],
      labels: ['security'],
    };
    expect(await call(watcher, 'put', path, custom)).toEqual({
      ...custom,
      emailDefault: false,
    });
    await call(watcher, 'put', path, { ...custom, activities: [] }, 400);
    await call(watcher, 'put', path, { level: 'custom' }, 400);
    await call(watcher, 'put', path, { level: 'all', email: 'yes' }, 400);
    await call(watcher, 'put', path, { ...custom, labels: ['gone'] }, 404);
  });

  it('follows a thread through its watch, a subscription and a mute', async () => {
    const repository = await createRepository(owner, 'threads');
    const issue = await call(
      owner,
      'post',
      `${repository}/issues`,
      { title: 'Bell' },
      201,
    );
    const path = `${repository}/issues/${issue.number}/subscription`;
    const watch = `${repository}/subscription`;

    expect(await call(watcher, 'get', path)).toMatchObject({
      subscribed: false,
      watching: false,
    });
    await call(watcher, 'put', watch, { level: 'all' });
    expect(await call(watcher, 'get', path)).toMatchObject({
      subscribed: false,
      watching: true,
    });
    await call(watcher, 'put', watch, {
      level: 'custom',
      activities: ['pull_requests'],
    });
    expect(await call(watcher, 'get', path)).toMatchObject({
      watching: false,
    });

    await call(watcher, 'put', watch, { level: 'all' });
    const mutedUntil = new Date(Date.now() + 60_000).toISOString();
    expect(
      await call(watcher, 'put', path, {
        subscribed: true,
        mute: 'date',
        mutedUntil,
      }),
    ).toEqual({
      subscribed: true,
      watching: false,
      email: null,
      emailDefault: false,
      mute: 'date',
      mutedUntil,
    });
    await call(watcher, 'put', path, { subscribed: true, mute: 'date' }, 400);
    await call(watcher, 'put', path, { subscribed: true, mute: 'ever' }, 400);
    // an unsubscribe outlasts the watch
    expect(
      await call(watcher, 'put', path, { subscribed: false }),
    ).toMatchObject({ subscribed: false, watching: false, mute: null });
  });

  it('lists a published release in the inbox', async () => {
    const repository = await createRepository(owner, 'released');
    await call(watcher, 'put', `${repository}/subscription`, { level: 'all' });
    const [{ id: repositoryId }] = await db()
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .where(eq(schema.repository.slug, 'released'));
    const [release] = await db()
      .insert(schema.release)
      .values({ repositoryId, tagName: 'v1.0', name: 'First' })
      .returning();
    await db().insert(schema.notification).values({
      userId: watcher.userId,
      releaseId: release.id,
      reason: 'watching',
      eventType: 'release.published',
      actorId: owner.userId,
    });
    const { notifications } = await call(watcher, 'get', '/api/notifications');
    expect(notifications).toMatchObject([
      {
        thread: null,
        release: { tagName: 'v1.0', title: 'First' },
        repository: { owner: owner.username, slug: 'released' },
      },
    ]);
  });

  it('unsubscribes by token alone, as a mail client posts it, and ignores a link prefetch', async () => {
    const repository = await createRepository(owner, 'mailed');
    const path = `${repository}/subscription`;
    await call(watcher, 'put', path, { level: 'all', email: true });
    const [{ repositoryId }] = await db()
      .select({ repositoryId: schema.repository.id })
      .from(schema.repository)
      .where(eq(schema.repository.slug, 'mailed'));
    const token = signUnsubscribeToken(process.env.BETTER_AUTH_SECRET!, {
      userId: watcher.userId,
      repositoryId,
    });
    const url = '/api/notifications/unsubscribe';

    // Scanners open every link in an email; only a POST may act.
    await request(app.getHttpServer()).get(url).query({ token });
    expect(await call(watcher, 'get', path)).toMatchObject({ email: true });

    await request(app.getHttpServer())
      .post(url)
      .query({ token })
      .type('form')
      .send('List-Unsubscribe=One-Click')
      .expect(204);
    expect(await call(watcher, 'get', path)).toMatchObject({
      level: 'all',
      email: false,
    });

    const [payload, signature] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ userId: owner.userId, repositoryId }),
    ).toString('base64url');
    for (const bad of [
      undefined,
      payload,
      `${forged}.${signature}`,
      `${payload}.AAAA`,
    ])
      await request(app.getHttpServer())
        .post(url)
        .query({ token: bad })
        .expect(400);
  });

  describe('in an organization', () => {
    const slug = `choices${stamp}`;
    const team = `/api/organizations/${slug}/teams/core`;
    const organizationId = `org_choices_${stamp}`;
    const teamId = `team_choices_${stamp}`;

    beforeAll(async () => {
      await db().insert(schema.organization).values({
        id: organizationId,
        name: 'Choices',
        slug,
        createdAt: new Date(),
      });
      await db()
        .insert(schema.member)
        .values(
          [
            { who: owner, role: 'owner' },
            { who: watcher, role: 'member' },
          ].map(({ who, role }) => ({
            id: `member_${who.username}`,
            organizationId,
            userId: who.userId,
            role,
            createdAt: new Date(),
          })),
        );
      await db().insert(schema.team).values({
        id: teamId,
        name: 'Core',
        organizationId,
        createdAt: new Date(),
      });
    });

    it('chooses its address among the verified ones', async () => {
      const id = `uem_${stamp}`;
      await db()
        .insert(schema.userEmail)
        .values({
          id,
          userId: watcher.userId,
          email: `work${stamp}@example.com`,
        });
      const path = `${settings}/addresses/${slug}`;
      await call(watcher, 'put', path, { emailId: id }, 422);
      await db()
        .update(schema.userEmail)
        .set({ verified: true })
        .where(eq(schema.userEmail.id, id));
      await call(watcher, 'put', path, { emailId: id }, 204);
      expect(await call(watcher, 'get', `${settings}/addresses`)).toEqual({
        addresses: [
          { organization: slug, organizationName: 'Choices', emailId: id },
        ],
      });
      for (const body of [{}, { emailId: '' }])
        await call(watcher, 'put', path, body, 400);
      expect(
        (await call(watcher, 'get', `${settings}/addresses`)).addresses[0],
      ).toMatchObject({ emailId: id });
      await call(watcher, 'put', path, { emailId: null }, 204);
      await call(
        watcher,
        'put',
        `${settings}/addresses/nowhere`,
        { emailId: null },
        404,
      );
    });

    it('watches what its owner creates, and what a member joins by invitation or team', async () => {
      await call(owner, 'patch', settings, { autoWatchCreated: true });
      await call(watcher, 'patch', settings, { autoWatchJoined: true });
      const first = await createRepository(owner, 'first', slug);
      const second = await createRepository(owner, 'second', slug);
      expect(await levelOf(owner, first)).toBe('all');
      const { slug: forked } = await call(
        owner,
        'post',
        `${first}/fork`,
        { name: 'forked', visibility: 'public' },
        201,
      );
      expect(
        await levelOf(owner, `/api/repositories/${owner.username}/${forked}`),
      ).toBe('all');
      expect(await levelOf(watcher, first)).toBe('participating');

      const give = (repository: string, role: string) =>
        call(owner, 'put', `${repository}/teams/${teamId}`, { role }, 204);
      await give(first, 'read');
      const join = () =>
        call(owner, 'put', `${team}/members/${watcher.username}`, {}, 204);
      await join();
      expect(await levelOf(watcher, first)).toBe('all');
      expect(await levelOf(watcher, second)).toBe('participating');

      await give(second, 'read');
      expect(await levelOf(watcher, second)).toBe('all');

      // neither a new role nor adding them again undoes their choice
      await call(watcher, 'put', `${second}/subscription`, {
        level: 'participating',
      });
      await give(second, 'write');
      await join();
      expect(await levelOf(watcher, second)).toBe('participating');

      const personal = await createRepository(owner, 'personal');
      await call(
        owner,
        'put',
        `${personal}/collaborators/${watcher.username}`,
        { role: 'read' },
      );
      const { invitations } = await call(watcher, 'get', '/api/invitations');
      await call(
        watcher,
        'post',
        `/api/invitations/${invitations[0].id}/accept`,
        undefined,
        204,
      );
      await vi.waitFor(async () =>
        expect(await levelOf(watcher, personal)).toBe('all'),
      );
    });

    it('watches the repositories of a team an organization invitation names', async () => {
      const username = `choiceinvited${stamp}`;
      const invited = { ...(await signUp(app, username)), username };
      await call(invited, 'patch', settings, { autoWatchJoined: true });
      const repository = await createRepository(owner, 'invited', slug);
      await call(
        owner,
        'put',
        `${repository}/teams/${teamId}`,
        { role: 'read' },
        204,
      );
      const auth = async (who: Account, path: string, body: object) => {
        const response = await request(app.getHttpServer())
          .post(`/api/auth/organization/${path}`)
          .set('cookie', who.cookie)
          .set('origin', 'http://127.0.0.1')
          .send(body);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        return response.body;
      };
      const { id: invitationId } = await auth(owner, 'invite-member', {
        email: `${username}@example.com`,
        role: 'member',
        organizationId,
        teamId,
      });
      await auth(invited, 'accept-invitation', { invitationId });
      expect(await levelOf(invited, repository)).toBe('all');
    });
  });
});
