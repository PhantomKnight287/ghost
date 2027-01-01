import type { ThreadTemplatesService } from '../../services/thread-templates/thread-templates.service.js';
import { ConfigService } from '@nestjs/config';
import path from 'node:path';
import { createDatabase, type Database, type Pool, schema } from '@ghost/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { publishEvent } from '../../lib/events/events.js';
import type { CodeownerRequestsService } from '../codeowners/codeowner-requests.service.js';
import type { StaleApprovalsService } from '../rulesets/stale-approvals.service.js';
import { closeIssue } from '../../lib/issues/close-issue.js';
import type { MailService } from '../../mail/mail.service.js';
import { IssuesService } from '../../resources/issues/issues.service.js';
import { NotificationsService } from '../../resources/notifications/notifications.service.js';
import { OutboxService } from '../events/outbox.service.js';
import { RepositoryAccessService } from '../git/repository-access/repository-access.service.js';
import type { MergedPullReferencesService } from '../issues/merged-pull-references.service.js';
import { IssueReferencesService } from '../issues/issue-references.service.js';
import { UsersService } from '../users/users.service.js';
import { NotificationSettingsService } from '../../resources/notifications/notification-settings.service.js';
import {
  autoWatch,
  autoWatchThroughTeams,
} from '../../lib/notifications/auto-watch.js';
import { HeldEmailsService } from './held-emails.service.js';
import { NotificationEmailsService } from './notification-emails.service.js';
import { NotifierService } from './notifier.service.js';
import { UnsubscribeService } from './unsubscribe.service.js';
import type { WebhookFanoutService } from '../webhooks/webhook-fanout.service.js';
import type { PullRequestRangesService } from '../pull-requests/pull-request-ranges.service.js';
import type { PullRefsService } from '../git/pull-refs/pull-refs.service.js';

// These issues never close a pull request, so no branch range is kept.
const noRanges = {
  atClose: async () => null,
} as unknown as PullRequestRangesService;
const noPullRefs = {} as PullRefsService;

const CONNECTION = process.env.TEST_DATABASE_URL;
const noWebhooks = {
  handle: async () => {},
} as unknown as WebhookFanoutService;
const noCodeownerRequests = {
  handle: async () => {},
} as unknown as CodeownerRequestsService;
const noStaleApprovals = {
  handle: async () => {},
} as unknown as StaleApprovalsService;
const MIGRATIONS = path.resolve(
  import.meta.dirname,
  '../../../../../packages/db/drizzle',
);

const OWNER = 'user_ntf_owner';
const ALICE = 'user_ntf_alice';
const BOB = 'user_ntf_bob';
const CAROL = 'user_ntf_carol';
const USERS = [OWNER, ALICE, BOB, CAROL];
const ORGANIZATION = 'org_ntf';

// Needs a throwaway Postgres; the suite is skipped without one.
describe.skipIf(!CONNECTION)('notifications', () => {
  let db: Database;
  let pool: Pool;
  let issues: IssuesService;
  let notifier: NotifierService;
  let outbox: OutboxService;
  let inbox: NotificationsService;
  let settings: NotificationSettingsService;
  let held: HeldEmailsService;
  let unsubscriptions: UnsubscribeService;
  let sendNotificationEmail: ReturnType<typeof vi.fn>;
  let repository: typeof schema.repository.$inferSelect;
  let secret: typeof schema.repository.$inferSelect;

  const ref = (requesterId: string, number: number) => ({
    username: 'ntf-owner',
    repo: 'app',
    number,
    requesterId,
  });

  const app = (requesterId: string) => ({
    username: 'ntf-owner',
    repo: 'app',
    requesterId,
  });

  const open = (
    body: string | null,
    authorId = OWNER,
    assignees: string[] = [],
  ) =>
    issues.createIssue({
      username: 'ntf-owner',
      repo: 'app',
      requesterId: authorId,
      body: { title: 'Bell', body: body ?? undefined, assignees },
    });

  /** Notifications as each user's inbox holds them, keyed by user id. */
  async function notified(issueId: string) {
    const rows = await db
      .select({
        userId: schema.notification.userId,
        reason: schema.notification.reason,
        eventType: schema.notification.eventType,
        unread: schema.notification.unread,
      })
      .from(schema.notification)
      .where(eq(schema.notification.issueId, issueId));
    return Object.fromEntries(rows.map(({ userId, ...row }) => [userId, row]));
  }

  /** Only someone with a role on the repository can be assigned. */
  const collaborate = (userId: string) =>
    db.insert(schema.repositoryCollaborator).values({
      repositoryId: repository.id,
      userId,
      role: 'read',
      acceptedAt: new Date(),
    });

  const emailsTo = () =>
    sendNotificationEmail.mock.calls.map(([to, email]) => [to, email.template]);

  beforeAll(async () => {
    ({ db, pool } = createDatabase({ connectionString: CONNECTION }));
    await migrate(db, { migrationsFolder: MIGRATIONS });
  });

  beforeEach(async () => {
    const access = new RepositoryAccessService(db);
    issues = new IssuesService(
      db,
      new UsersService(db, new ConfigService()),
      access,
      new IssueReferencesService(db),
      noRanges,
      noPullRefs,
      { close: async () => {} } as unknown as MergedPullReferencesService,
      {} as ThreadTemplatesService,
    );
    sendNotificationEmail = vi.fn();
    const mail = { sendNotificationEmail } as unknown as MailService;
    const unsubscribe = new UnsubscribeService(
      db,
      new ConfigService({
        BETTER_AUTH_SECRET: 'secret',
        BETTER_AUTH_URL: 'https://api.test/',
      }),
    );
    held = new HeldEmailsService(db, access, mail, unsubscribe);
    unsubscriptions = unsubscribe;
    settings = new NotificationSettingsService(db);
    notifier = new NotifierService(
      db,
      access,
      new NotificationEmailsService(db, mail, held, unsubscribe),
    );
    outbox = new OutboxService(
      db,
      notifier,
      noWebhooks,
      noCodeownerRequests,
      noStaleApprovals,
      { pool },
    );
    inbox = new NotificationsService(db, access, issues);

    await db.delete(schema.user).where(inArray(schema.user.id, USERS));
    await db
      .delete(schema.organization)
      .where(eq(schema.organization.id, ORGANIZATION));
    await db.insert(schema.user).values(
      USERS.map((id) => {
        const name = id.replace('user_ntf_', '');
        return {
          id,
          name,
          email: `ntf-${name}@example.com`,
          username: `ntf-${name}`,
          emailVerified: true,
        };
      }),
    );
    [repository, secret] = await db
      .insert(schema.repository)
      .values([
        { name: 'app', slug: 'app', ownerId: OWNER, visibility: 'public' },
        { name: 'secret', slug: 'secret', ownerId: OWNER },
      ])
      .returning();
  });

  afterAll(async () => {
    await db.delete(schema.user).where(inArray(schema.user.id, USERS));
    await db
      .delete(schema.organization)
      .where(eq(schema.organization.id, ORGANIZATION));
    await pool?.end();
  });

  it('notifies mentioned and assigned people when an issue opens, and subscribes them', async () => {
    await collaborate(BOB);
    const issue = await open('@ntf-alice can you look? cc @ntf-nobody', OWNER, [
      'ntf-bob',
    ]);
    await outbox.drain();

    expect(await notified(issue.id)).toEqual({
      [ALICE]: { reason: 'mentioned', eventType: 'issue.opened', unread: true },
      [BOB]: { reason: 'assigned', eventType: 'issue.opened', unread: true },
    });
    expect(emailsTo().sort()).toEqual([
      ['ntf-alice@example.com', 'thread-opened'],
      ['ntf-bob@example.com', 'thread-opened'],
    ]);
    expect(sendNotificationEmail.mock.calls[0][1]).toMatchObject({
      threadId: issue.id,
      subject: '[ntf-owner/app] Bell (#1)',
      context: {
        actor: 'ntf-owner',
        path: '/ntf-owner/app/issues/1',
        number: 1,
      },
    });

    const subscribers = await db
      .select({ userId: schema.issueSubscription.userId })
      .from(schema.issueSubscription)
      .where(eq(schema.issueSubscription.issueId, issue.id));
    expect(subscribers.map((row) => row.userId).sort()).toEqual(
      [ALICE, BOB, OWNER].sort(),
    );
  });

  it('notifies the author and earlier commenters about a comment, never the commenter', async () => {
    const issue = await open(null);
    await issues.createComment({
      ...ref(CAROL, issue.number),
      body: 'Same here.',
    });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [OWNER]: { reason: 'author', eventType: 'issue.commented', unread: true },
    });

    await issues.createComment({ ...ref(OWNER, issue.number), body: 'Fixed.' });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [OWNER]: { reason: 'author', eventType: 'issue.commented', unread: true },
      [CAROL]: {
        reason: 'subscribed',
        eventType: 'issue.commented',
        unread: true,
      },
    });
    expect(sendNotificationEmail.mock.calls.at(-1)?.[1]).toMatchObject({
      template: 'thread-comment',
      context: { body: 'Fixed.', file: null, reason: 'subscribed' },
    });
  });

  it('follows watching and ignoring, and an unsubscribe outlasts commenting but not a mention', async () => {
    await inbox.setWatch(app(ALICE), { level: 'all' });
    await inbox.setWatch(app(BOB), { level: 'ignore' });
    const issue = await open('@ntf-bob');
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [ALICE]: { reason: 'watching', eventType: 'issue.opened', unread: true },
    });

    await inbox.setSubscription(ref(ALICE, issue.number), {
      subscribed: false,
    });
    await issues.createComment({ ...ref(ALICE, issue.number), body: 'hm' });
    await issues.createComment({
      ...ref(OWNER, issue.number),
      body: 'hm indeed',
    });
    await outbox.drain();
    expect((await notified(issue.id))[ALICE]?.eventType).toBe('issue.opened');

    await issues.createComment({
      ...ref(OWNER, issue.number),
      body: '@ntf-alice ping',
    });
    await outbox.drain();
    expect((await notified(issue.id))[ALICE]).toMatchObject({
      reason: 'mentioned',
    });
    await expect(
      inbox.getSubscription(ref(ALICE, issue.number)),
    ).resolves.toEqual({
      subscribed: false,
      watching: false,
      email: null,
      emailDefault: true,
      mute: null,
      mutedUntil: null,
    });

    await inbox.setWatch(app(ALICE), { level: 'participating' });
    await expect(
      inbox.getWatch({
        username: 'ntf-owner',
        repo: 'app',
        requesterId: ALICE,
      }),
    ).resolves.toMatchObject({ level: 'participating', email: null });
  });

  describe('choices', () => {
    const emailed = () =>
      sendNotificationEmail.mock.calls.map(([to, email]) => [
        to.replace('ntf-', '').replace('@example.com', ''),
        email.template,
      ]);
    /** Whether ALICE is emailed about, and has in the inbox, what `act` does. */
    async function heardBy(act: () => Promise<unknown>) {
      sendNotificationEmail.mockClear();
      await db.delete(schema.notification);
      await act();
      await outbox.drain();
      const rows = await db
        .select({ id: schema.notification.id })
        .from(schema.notification)
        .where(eq(schema.notification.userId, ALICE));
      return {
        inbox: rows.length > 0,
        email: emailed().some(([to]) => to === 'alice'),
      };
    }
    const comment = (number: number, body = 'news') =>
      issues.createComment({ ...ref(OWNER, number), body });
    const labels = async (...names: string[]) => {
      const rows = await db
        .insert(schema.label)
        .values(names.map((name) => ({ repositoryId: repository.id, name })))
        .returning({ id: schema.label.id });
      return rows.map((row) => row.id);
    };
    const publishRelease = async (isDraft = false) => {
      const [release] = await db
        .insert(schema.release)
        .values({
          repositoryId: repository.id,
          tagName: `v${Math.random()}`,
          name: 'One\nBcc: x',
          isDraft,
          authorId: OWNER,
        })
        .returning();
      await publishEvent(db, {
        type: 'release.published',
        repositoryId: repository.id,
        actorId: OWNER,
        payload: { releaseId: release.id },
      });
      return release;
    };
    const inboxOnly = { inbox: true, email: false };
    const both = { inbox: true, email: true };
    const neither = { inbox: false, email: false };

    it('emails a watcher only once they opt in, and the watch overrides the account', async () => {
      const issue = await open(null);
      const news = () => heardBy(() => comment(issue.number));
      const watchEmail = async (email?: boolean | null) =>
        inbox.setWatch(app(ALICE), { level: 'all', email });

      expect(await watchEmail()).toMatchObject({
        email: null,
        emailDefault: false,
      });
      expect(await news()).toEqual(inboxOnly);

      await settings.update(ALICE, {
        emailReasons: ['watching'],
      });
      expect(await inbox.getWatch(app(ALICE))).toMatchObject({
        email: null,
        emailDefault: true,
      });
      expect(await news()).toEqual(both);

      expect(await watchEmail(false)).toMatchObject({ email: false });
      expect(await news()).toEqual(inboxOnly);
      // left out, the choice stays
      expect(await watchEmail()).toMatchObject({ email: false });

      await settings.update(ALICE, { emailReasons: [] });
      await watchEmail(true);
      expect(await news()).toEqual(both);
      expect(await watchEmail(null)).toMatchObject({ email: null });

      const started = await db
        .select({ id: schema.outboxEvent.id })
        .from(schema.outboxEvent)
        .where(
          and(
            eq(schema.outboxEvent.repositoryId, repository.id),
            eq(schema.outboxEvent.type, 'watch.started'),
          ),
        );
      expect(started).toHaveLength(1);
    });

    it('forgets the choices when a watch or subscription ends', async () => {
      const issue = await open(null);
      await inbox.setWatch(app(ALICE), {
        level: 'all',
        email: true,
        emailEvents: ['opened'],
      });
      expect(
        await inbox.setWatch(app(ALICE), { level: 'ignore', email: true }),
      ).toMatchObject({ level: 'ignore', email: null, emailEvents: null });

      const thread = ref(ALICE, issue.number);
      await inbox.setSubscription(thread, {
        subscribed: true,
        email: true,
        mute: 'close',
      });
      expect(
        await inbox.setSubscription(thread, { subscribed: false, email: true }),
      ).toMatchObject({ subscribed: false, email: null, mute: null });
    });

    it('treats a subscribed thread as watched until its subscriber takes part', async () => {
      const issue = await open(null);
      const thread = ref(ALICE, issue.number);
      const news = () => heardBy(() => comment(issue.number));

      await inbox.setSubscription(thread, { subscribed: true });
      expect(await news()).toEqual(inboxOnly);
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      expect(await news()).toEqual(both);
      await inbox.setSubscription(thread, { subscribed: true, email: false });
      expect(await news()).toEqual(inboxOnly);

      await inbox.setSubscription(thread, { subscribed: true, email: null });
      await inbox.setWatch(app(ALICE), { level: 'participating' });
      expect(await news()).toEqual(inboxOnly);
      await issues.createComment({ ...thread, body: 'me too' });
      await outbox.drain();
      expect(await inbox.getSubscription(thread)).toMatchObject({
        email: null,
        emailDefault: true,
      });
      expect(await news()).toEqual(both);
      await settings.update(ALICE, { emailReasons: ['mentioned'] });
      expect(await news()).toEqual(inboxOnly);
    });

    it('emails direct reasons by the account alone', async () => {
      const issue = await open(null);
      const mention = () => heardBy(() => comment(issue.number, '@ntf-alice'));
      expect(await mention()).toEqual(both);
      await inbox.setSubscription(ref(ALICE, issue.number), {
        subscribed: true,
        email: false,
      });
      expect(await mention()).toEqual(both);
      await settings.update(ALICE, { emailReasons: ['assigned'] });
      expect(await mention()).toEqual(inboxOnly);
    });

    it('emails followers about the events they chose, the repository over the account', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { emailEvents: ['opened', 'closed'] });
      const issue = await open(null);
      await outbox.drain();
      const news = () => heardBy(() => comment(issue.number));
      expect(await news()).toEqual(inboxOnly);
      expect(
        await heardBy(() => issues.closeIssue(ref(OWNER, issue.number))),
      ).toEqual(both);

      await inbox.setWatch(app(ALICE), {
        level: 'all',
        emailEvents: ['commented'],
      });
      expect(await news()).toEqual(both);
      expect(
        await heardBy(() => issues.reopenIssue(ref(OWNER, issue.number))),
      ).toEqual(inboxOnly);
    });

    it('narrows a custom watch to activities', async () => {
      const watch = (activities: ('issues' | 'pull_requests' | 'releases')[]) =>
        inbox.setWatch(app(ALICE), { level: 'custom', activities });

      expect(await watch(['issues'])).toMatchObject({
        level: 'custom',
        activities: ['issues'],
        labels: [],
      });
      expect(await heardBy(() => open(null))).toEqual(inboxOnly);
      expect(await heardBy(() => publishRelease())).toEqual(neither);

      await watch(['releases']);
      expect(await heardBy(() => open(null))).toEqual(neither);
      expect(await heardBy(() => publishRelease())).toEqual(inboxOnly);

      await watch(['pull_requests']);
      expect(await heardBy(() => open(null))).toEqual(neither);
    });

    it('narrows a custom watch to labels, and hears of one added later once', async () => {
      const ids = await labels('security', 'bug', 'docs');
      const filtered = ['Security', 'bug'];
      expect(
        await inbox.setWatch(app(ALICE), {
          level: 'custom',
          activities: ['issues'],
          labels: filtered,
          email: true,
        }),
      ).toMatchObject({ labels: ['bug', 'security'] });
      await inbox.setWatch(app(BOB), { level: 'all', email: true });

      const issue = await open(null);
      const label = (names: string[]) =>
        issues.setIssueLabels({ ...ref(OWNER, issue.number), names });
      expect(await heardBy(() => comment(issue.number))).toEqual(neither);
      expect(await heardBy(() => label(['docs']))).toEqual(neither);
      expect(await heardBy(() => label(['docs', 'security', 'bug']))).toEqual(
        both,
      );
      // one email for two labels, and none to a watch without a filter
      expect(emailed()).toEqual([['alice', 'thread-labeled']]);
      expect(await heardBy(() => comment(issue.number))).toEqual(both);

      await db.delete(schema.label).where(inArray(schema.label.id, ids));
      expect(await inbox.getWatch(app(ALICE))).toMatchObject({ labels: [] });
      await expect(
        inbox.setWatch(app(ALICE), {
          level: 'custom',
          activities: ['issues'],
          labels: ['gone'],
        }),
      ).rejects.toThrow('Label not found: gone');
    });

    it('puts a release in the inbox of whoever watches, and skips a draft', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      const issue = await open('@ntf-alice');
      await outbox.drain();
      expect(await heardBy(() => publishRelease(true))).toEqual(neither);
      expect(await heardBy(() => publishRelease())).toEqual(both);
      expect(sendNotificationEmail.mock.calls[0][1]).toMatchObject({
        template: 'release-published',
        subject: '[ntf-owner/app] Release: One Bcc: x',
      });
      await comment(issue.number, '@ntf-alice');
      await outbox.drain();
      const { notifications } = await inbox.list(ALICE, {});
      expect(notifications).toMatchObject([
        { release: null, thread: { number: issue.number, state: 'open' } },
        { thread: null, release: { title: 'One\nBcc: x' } },
      ]);
      expect(await inbox.unreadCount(ALICE)).toEqual({ count: 2 });
    });

    it('mutes a thread until a mention, its close or a date', async () => {
      const issue = await open(null);
      const thread = ref(ALICE, issue.number);
      const news = () => heardBy(() => comment(issue.number));
      const mute = (
        mute: 'mention' | 'close' | 'date' | null,
        mutedUntil?: string,
      ) =>
        inbox.setSubscription(thread, {
          subscribed: true,
          email: true,
          mute,
          mutedUntil,
        });
      // a watch must not carry on what the thread mutes
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });

      expect(await mute('mention')).toMatchObject({ mute: 'mention' });
      expect(await news()).toEqual(neither);
      expect(await heardBy(() => comment(issue.number, '@ntf-alice'))).toEqual(
        both,
      );
      expect(await inbox.getSubscription(thread)).toMatchObject({ mute: null });
      expect(await news()).toEqual(both);

      await mute('close');
      expect(await news()).toEqual(neither);
      expect(
        await heardBy(() => issues.closeIssue(ref(OWNER, issue.number))),
      ).toEqual(both);
      expect(await news()).toEqual(both);

      await expect(mute('date')).rejects.toThrow('date in the future');
      await expect(mute('date', '2020-01-01T00:00:00Z')).rejects.toThrow();
      const until = new Date(Date.now() + 60_000).toISOString();
      expect(await mute('date', until)).toMatchObject({
        mute: 'date',
        mutedUntil: until,
      });
      expect(await news()).toEqual(neither);
      await db
        .update(schema.issueSubscription)
        .set({ mutedUntil: new Date(0) })
        .where(eq(schema.issueSubscription.userId, ALICE));
      expect(await inbox.getSubscription(thread)).toMatchObject({
        mute: null,
        mutedUntil: null,
      });
      expect(await news()).toEqual(both);
    });

    const heldRows = () =>
      db
        .select()
        .from(schema.heldEmail)
        .where(
          and(
            eq(schema.heldEmail.userId, ALICE),
            isNull(schema.heldEmail.settledAt),
          ),
        );
    const TOMORROW = new Date(Date.now() + 25 * 60 * 60 * 1000);

    it('gathers watched activity into one digest, and sends the rest at once', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'daily' });
      const first = await open(null);
      const second = await open(null);
      const read = await open(null);
      expect(
        await heardBy(async () => {
          await comment(first.number);
          await comment(first.number);
          await comment(second.number);
          await comment(read.number);
        }),
      ).toEqual(inboxOnly);
      expect(await heardBy(() => comment(second.number, '@ntf-alice'))).toEqual(
        both,
      );

      await db.delete(schema.heldEmail);
      sendNotificationEmail.mockClear();
      await comment(first.number);
      await comment(first.number);
      await comment(read.number);
      await publishRelease();
      await outbox.drain();
      await db
        .update(schema.notification)
        .set({ unread: false })
        .where(eq(schema.notification.issueId, read.id));

      await held.sweep();
      expect(sendNotificationEmail).not.toHaveBeenCalled();
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([['alice', 'digest']]);
      const [, email] = sendNotificationEmail.mock.calls[0];
      expect(email.subject).toBe('2 updates on Ghost');
      expect(email.context).toMatchObject({
        unlisted: 0,
        threads: [
          {
            path: `/ntf-owner/app/issues/${first.number}`,
            events: [
              { actor: 'ntf-owner', eventType: 'issue.commented' },
              { actor: 'ntf-owner', eventType: 'issue.commented' },
            ],
          },
          { number: null, events: [{ eventType: 'release.published' }] },
        ],
      });
      expect(await heldRows()).toEqual([]);
    });

    it('holds even a mention through quiet hours, and drops what is no longer wanted', async () => {
      const hour = new Date().getUTCHours();
      await settings.update(ALICE, {
        quietStart: hour,
        quietEnd: (hour + 2) % 24,
      });
      const issue = await open(null);
      const mention = () => heardBy(() => comment(issue.number, '@ntf-alice'));
      expect(await mention()).toEqual(inboxOnly);
      expect(await heldRows()).toMatchObject([{ reason: 'mentioned' }]);
      sendNotificationEmail.mockRejectedValueOnce(new Error('relay down'));
      await held.sweep(TOMORROW);
      expect(await heldRows()).toHaveLength(1);

      sendNotificationEmail.mockClear();
      await settings.update(ALICE, { emailReasons: [] });
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([]);
      expect(await heldRows()).toEqual([]);
    });

    it('gives up on what stayed unsent for days, and sends on its own timer', async () => {
      await settings.update(ALICE, { digest: 'hourly' });
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await open(null);
      await outbox.drain();
      expect(await heldRows()).toHaveLength(1);
      await db.update(schema.heldEmail).set({ sendAt: new Date() });
      held.onApplicationBootstrap();
      try {
        await vi.waitFor(() =>
          expect(emailed()).toEqual([['alice', 'digest']]),
        );
      } finally {
        await held.onApplicationShutdown();
      }

      sendNotificationEmail.mockClear();
      await open(null);
      await outbox.drain();
      await held.sweep(new Date(Date.now() + 4 * 24 * 60 * 60 * 1000));
      expect(emailed()).toEqual([]);
      expect(await heldRows()).toEqual([]);
    });

    it('keeps the settings it is not given, and refuses half of quiet hours', async () => {
      expect(await settings.get(ALICE)).toEqual(
        schema.defaultNotificationSettings,
      );
      await settings.update(ALICE, { quietStart: 22, quietEnd: 7 });
      expect(await settings.update(ALICE, { digest: 'daily' })).toMatchObject({
        quietStart: 22,
        digest: 'daily',
        emailReasons: schema.defaultNotificationSettings.emailReasons,
      });
      for (const quiet of [
        { quietStart: 1 },
        { quietStart: 1, quietEnd: null },
        { quietStart: 1, quietEnd: 1 },
      ])
        await expect(settings.update(ALICE, quiet)).rejects.toThrow(
          'Quiet hours',
        );
      await settings.update(ALICE, { quietStart: null, quietEnd: null });
      expect(await settings.get(ALICE)).toMatchObject({ quietStart: null });
    });

    it('emails an organization’s repositories to the address chosen for it', async () => {
      await db.insert(schema.organization).values({
        id: ORGANIZATION,
        name: 'Acme',
        slug: 'ntf-acme',
        createdAt: new Date(),
      });
      await expect(
        settings.setAddress(ALICE, 'ntf-acme', null),
      ).rejects.toThrow('Organization not found');
      await db.insert(schema.member).values({
        id: 'member_ntf_alice',
        organizationId: ORGANIZATION,
        userId: ALICE,
        role: 'member',
        createdAt: new Date(),
      });
      await db.insert(schema.userEmail).values([
        { id: 'uem_ntf', userId: ALICE, email: 'a@work.test', verified: true },
        { id: 'uem_ntf_new', userId: ALICE, email: 'b@work.test' },
        {
          id: 'uem_ntf_bob',
          userId: BOB,
          email: 'c@work.test',
          verified: true,
        },
      ]);
      for (const id of ['uem_ntf_new', 'uem_ntf_bob'])
        await expect(
          settings.setAddress(ALICE, 'ntf-acme', id),
        ).rejects.toThrow('verified');
      await settings.setAddress(ALICE, 'NTF-Acme', 'uem_ntf');
      expect(await settings.addresses(ALICE)).toEqual({
        addresses: [
          {
            organization: 'ntf-acme',
            organizationName: 'Acme',
            emailId: 'uem_ntf',
          },
        ],
      });

      const recipients = async () => {
        sendNotificationEmail.mockClear();
        await outbox.drain();
        return sendNotificationEmail.mock.calls.map(([to]) => to);
      };
      await open('@ntf-alice');
      expect(await recipients()).toEqual(['ntf-alice@example.com']);
      await db
        .update(schema.repository)
        .set({ organizationId: ORGANIZATION })
        .where(eq(schema.repository.id, repository.id));
      const mention = () =>
        issues.createIssue({
          username: 'ntf-acme',
          repo: 'app',
          requesterId: OWNER,
          body: { title: 'Bell', body: '@ntf-alice' },
        });
      await mention();
      expect(await recipients()).toEqual(['a@work.test']);
      await settings.setAddress(ALICE, 'ntf-acme', null);
      await mention();
      expect(await recipients()).toEqual(['ntf-alice@example.com']);
    });

    it('unsubscribes from what an email was about with its token alone', async () => {
      const click = async () => {
        const headers = sendNotificationEmail.mock.calls.at(-1)?.[1].headers;
        expect(headers['List-Unsubscribe-Post']).toBe(
          'List-Unsubscribe=One-Click',
        );
        const url = new URL(headers['List-Unsubscribe'].slice(1, -1));
        expect(url.origin + url.pathname).toBe(
          'https://api.test/api/notifications/unsubscribe',
        );
        await unsubscriptions.unsubscribe(url.searchParams.get('token') ?? '');
      };
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      const issue = await open(null);
      const news = () => heardBy(() => comment(issue.number));
      expect(await news()).toEqual(both);
      await click();
      expect(await inbox.getWatch(app(ALICE))).toMatchObject({
        level: 'all',
        email: false,
      });

      const mention = () => heardBy(() => comment(issue.number, '@ntf-alice'));
      expect(await mention()).toEqual(both);
      await click();
      expect(await mention()).toEqual(inboxOnly);
      expect((await settings.get(ALICE)).emailReasons).toEqual([
        'assigned',
        'team_mentioned',
        'review_requested',
        'participating',
      ]);

      expect(await news()).toEqual(both);
      await click();
      expect(await news()).toEqual(inboxOnly);

      // a digest turns off everything it gathered, watches that asked for email included
      await inbox.setSubscription(ref(ALICE, issue.number), {
        subscribed: true,
        email: true,
      });
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      await open(null);
      await outbox.drain();
      await held.sweep(TOMORROW);
      await click();
      expect(await inbox.getWatch(app(ALICE))).toMatchObject({
        email: null,
        emailDefault: false,
      });
      expect(await news()).toEqual(both);

      await expect(unsubscriptions.unsubscribe('')).rejects.toThrow();
      await expect(unsubscriptions.unsubscribe('e30.AAAA')).rejects.toThrow(
        'not valid',
      );
    });

    it('notifies everyone else when someone opens an issue assigned to and mentioning themselves', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all' });
      const issue = await open('@ntf-owner @ntf-bob', OWNER, ['ntf-owner']);
      await outbox.drain();
      expect(Object.keys(await notified(issue.id)).sort()).toEqual(
        [ALICE, BOB].sort(),
      );
    });

    it('keeps participating off when only watching is on', async () => {
      const issue = await open(null, ALICE);
      await outbox.drain();
      await settings.update(ALICE, { emailReasons: ['watching'] });
      const news = () => heardBy(() => comment(issue.number));
      expect(await news()).toEqual(inboxOnly);
      // the repository's own choice still counts
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      expect(await news()).toEqual(both);
    });

    it('hears of a second label its watch awaits, whichever was there first', async () => {
      const ids = await labels('one', 'two');
      const names = ids[0] < ids[1] ? ['one', 'two'] : ['two', 'one'];
      await inbox.setWatch(app(ALICE), {
        level: 'custom',
        activities: ['issues'],
        labels: names,
      });
      const issue = await open(null);
      for (const added of [names.slice(0, 1), names])
        expect(
          await heardBy(() =>
            issues.setIssueLabels({
              ...ref(OWNER, issue.number),
              names: added,
            }),
          ),
        ).toEqual(inboxOnly);
    });

    it('refuses a mute until a date it cannot read', async () => {
      const issue = await open(null);
      await expect(
        inbox.setSubscription(ref(ALICE, issue.number), {
          subscribed: true,
          mute: 'date',
          mutedUntil: '2027-W01-1',
        }),
      ).rejects.toThrow('date in the future');
    });

    it('hides a release that went back to a draft from the inbox and the digest', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      const release = await publishRelease();
      await outbox.drain();
      expect(await inbox.unreadCount(ALICE)).toEqual({ count: 1 });
      await db
        .update(schema.release)
        .set({ isDraft: true, name: 'Secret' })
        .where(eq(schema.release.id, release.id));
      expect((await inbox.list(ALICE, {})).notifications).toEqual([]);
      expect(await inbox.unreadCount(ALICE)).toEqual({ count: 0 });
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([]);
      expect(await heldRows()).toEqual([]);
    });

    it('leaves out of a digest what was read or muted, even once there is more', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      const read = await open(null);
      const muted = await open(null);
      await outbox.drain();
      const { notifications } = await inbox.list(ALICE, {});
      const entry = notifications.find(
        ({ thread }) => thread?.number === read.number,
      );
      await inbox.setUnread(ALICE, entry?.id ?? '', false);
      await inbox.setSubscription(ref(ALICE, muted.number), {
        subscribed: true,
        email: true,
        mute: 'date',
        mutedUntil: TOMORROW.toISOString(),
      });
      await comment(read.number);
      await outbox.drain();
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([['alice', 'digest']]);
      expect(sendNotificationEmail.mock.calls[0][1].context.threads).toEqual([
        expect.objectContaining({
          number: read.number,
          events: [{ actor: 'ntf-owner', eventType: 'issue.commented' }],
          reasons: ['watching'],
        }),
      ]);

      await comment(read.number);
      await outbox.drain();
      await inbox.markAllRead(ALICE);
      expect(await heldRows()).toEqual([]);
    });

    it('retries only the address whose summary failed, and lists an issue and a release apart', async () => {
      await db.insert(schema.organization).values({
        id: ORGANIZATION,
        name: 'Acme',
        slug: 'ntf-acme',
        createdAt: new Date(),
      });
      await db.insert(schema.userEmail).values({
        id: 'uem_ntf',
        userId: ALICE,
        email: 'a@work.test',
        verified: true,
      });
      await db.insert(schema.notificationAddress).values({
        userId: ALICE,
        organizationId: ORGANIZATION,
        emailId: 'uem_ntf',
      });
      const [work] = await db
        .insert(schema.repository)
        .values({
          name: 'work',
          slug: 'work',
          ownerId: OWNER,
          organizationId: ORGANIZATION,
          visibility: 'public',
        })
        .returning();
      await settings.update(ALICE, { digest: 'hourly' });
      await db.insert(schema.repositoryWatch).values(
        [repository.id, work.id].map((repositoryId) => ({
          userId: ALICE,
          repositoryId,
          level: 'all' as const,
          email: true,
        })),
      );
      const issue = await open(null);
      const release = await publishRelease();
      await db
        .update(schema.release)
        .set({ tagName: String(issue.number) })
        .where(eq(schema.release.id, release.id));
      await issues.createIssue({
        username: 'ntf-acme',
        repo: 'work',
        requesterId: OWNER,
        body: { title: 'Work' },
      });
      await outbox.drain();

      sendNotificationEmail.mockImplementation(async (to: string) => {
        if (to === 'a@work.test') throw new Error('mailbox full');
      });
      await held.sweep(TOMORROW);
      const personal = sendNotificationEmail.mock.calls.find(
        ([to]) => to === 'ntf-alice@example.com',
      );
      expect(personal?.[1].subject).toBe('2 updates on Ghost');
      expect(await heldRows()).toHaveLength(1);

      sendNotificationEmail.mockReset();
      await held.sweep(TOMORROW);
      expect(sendNotificationEmail.mock.calls.map(([to]) => to)).toEqual([
        'a@work.test',
      ]);
      expect(await heldRows()).toEqual([]);

      // what was sent is settled before the next address is tried, whatever becomes of that
      await comment(issue.number);
      await issues.createIssue({
        username: 'ntf-acme',
        repo: 'work',
        requesterId: OWNER,
        body: { title: 'More work' },
      });
      await outbox.drain();
      const waiting: number[] = [];
      sendNotificationEmail.mockImplementation(async () => {
        waiting.push((await heldRows()).length);
      });
      await held.sweep(TOMORROW);
      expect(waiting).toEqual([2, 1]);
    });

    it('sends an event once, however often it is retried around its summary', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      const handle = vi.fn().mockRejectedValue(new Error('hook down'));
      const flaky = new OutboxService(
        db,
        notifier,
        { handle } as unknown as WebhookFanoutService,
        noCodeownerRequests,
        noStaleApprovals,
        { pool },
      );
      await open(null);
      await flaky.drain();
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([['alice', 'digest']]);

      await flaky.drain();
      expect(await heldRows()).toEqual([]);
      // nor at once, now that nothing holds it
      await settings.update(ALICE, { digest: 'off' });
      await flaky.drain();
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([['alice', 'digest']]);
    });

    it('sends without holding up the inbox, once between two instances', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      await open(null);
      await outbox.drain();
      let delivered = () => {};
      sendNotificationEmail.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            delivered = resolve;
          }),
      );
      const sweeping = held.sweep(TOMORROW);
      await vi.waitFor(() =>
        expect(sendNotificationEmail).toHaveBeenCalledTimes(1),
      );
      await held.sweep(TOMORROW);
      await inbox.markAllRead(ALICE);
      delivered();
      await sweeping;
      expect(sendNotificationEmail).toHaveBeenCalledTimes(1);
      expect(await heldRows()).toEqual([]);
    });

    it('drops only the email held for what a filter marks read', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      await open(null);
      await outbox.drain();
      expect(await heldRows()).toHaveLength(1);

      await inbox.markAllRead(ALICE, { reason: 'assigned' });
      expect(await heldRows()).toHaveLength(1);
      const { username, repo } = app(ALICE);
      await inbox.markAllRead(ALICE, { repository: `${username}/${repo}` });
      expect(await heldRows()).toEqual([]);
    });

    it('leaves out what was read between claiming and loading it, though more came', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      const issue = await open(null);
      await outbox.drain();
      const sweeper = held as unknown as {
        claim(userId: string, now: Date): Promise<string[]>;
      };
      const claim = sweeper.claim.bind(held);
      vi.spyOn(sweeper, 'claim').mockImplementationOnce(async (...args) => {
        const claimed = await claim(...args);
        await inbox.markAllRead(ALICE);
        await comment(issue.number);
        await outbox.drain();
        return claimed;
      });
      await held.sweep(TOMORROW);
      expect(emailed()).toEqual([]);

      await held.sweep(TOMORROW);
      expect(sendNotificationEmail.mock.calls[0][1].context.threads).toEqual([
        expect.objectContaining({
          events: [{ actor: 'ntf-owner', eventType: 'issue.commented' }],
        }),
      ]);
    });

    it('gives a summary with more in it a key of its own', async () => {
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      await settings.update(ALICE, { digest: 'hourly' });
      sendNotificationEmail.mockRejectedValue(new Error('gone'));
      for (let i = 0; i < 2; i++) {
        await open(null);
        await outbox.drain();
        await held.sweep(TOMORROW);
      }
      const [first, second] = sendNotificationEmail.mock.calls.map(
        ([, email]) => email.idempotencyKey,
      );
      expect(first).not.toBe(second);
    });

    it('keeps emailing whoever an API from before the column subscribed', async () => {
      const issue = await open(null, BOB);
      await outbox.drain();
      await db
        .insert(schema.issueSubscription)
        .values({ userId: ALICE, issueId: issue.id, subscribed: true });
      expect(await heardBy(() => comment(issue.number))).toEqual(both);
    });

    it('turns participating off from a digest, in repositories watched with email too', async () => {
      const issue = await open(null, ALICE);
      await outbox.drain();
      await inbox.setWatch(app(ALICE), { level: 'all', email: true });
      const news = () => heardBy(() => comment(issue.number));
      expect(await news()).toEqual(both);
      const { 'List-Unsubscribe': link } = unsubscriptions.headersFor({
        userId: ALICE,
        reasons: ['participating'],
      });
      await unsubscriptions.unsubscribe(
        new URL(link.slice(1, -1)).searchParams.get('token') ?? '',
      );
      expect(await news()).toEqual(inboxOnly);
      expect(await inbox.getWatch(app(ALICE))).toMatchObject({ email: true });
    });

    it('watches through a team only what the team newly gives', async () => {
      await db.insert(schema.organization).values({
        id: ORGANIZATION,
        name: 'Acme',
        slug: 'ntf-acme',
        createdAt: new Date(),
      });
      await db.insert(schema.team).values(
        ['team_ntf', 'team_ntf_other'].map((id) => ({
          id,
          name: id,
          organizationId: ORGANIZATION,
          createdAt: new Date(),
        })),
      );
      await db.insert(schema.teamMember).values(
        [ALICE, BOB, CAROL].map((userId) => ({
          id: `tm_${userId}`,
          teamId: 'team_ntf',
          userId,
        })),
      );
      // BOB has it as a collaborator, CAROL through another team, and OWNER did not ask
      await collaborate(BOB);
      await db.insert(schema.teamMember).values([
        { id: 'tm_carol_2', teamId: 'team_ntf_other', userId: CAROL },
        { id: 'tm_owner', teamId: 'team_ntf', userId: OWNER },
      ]);
      await db.insert(schema.repositoryTeam).values(
        ['team_ntf', 'team_ntf_other'].map((teamId) => ({
          teamId,
          repositoryId: repository.id,
          role: 'read' as const,
        })),
      );
      for (const userId of [ALICE, BOB, CAROL])
        await settings.update(userId, { autoWatchJoined: true });

      await autoWatchThroughTeams(db, {
        teamIds: ['team_ntf'],
        repositoryId: repository.id,
      });
      const watches = await db
        .select({ userId: schema.repositoryWatch.userId })
        .from(schema.repositoryWatch)
        .where(eq(schema.repositoryWatch.repositoryId, repository.id));
      expect(watches).toEqual([{ userId: ALICE }]);
      // joined both teams with one invitation, neither is a way in from before
      await autoWatchThroughTeams(db, {
        teamIds: ['team_ntf', 'team_ntf_other'],
        userId: CAROL,
      });
      expect(await inbox.getWatch(app(CAROL))).toMatchObject({ level: 'all' });
    });

    it('finds who may read a repository in one go, as one at a time', async () => {
      await db.insert(schema.repositoryCollaborator).values({
        repositoryId: secret.id,
        userId: ALICE,
        role: 'read',
        acceptedAt: new Date(),
      });
      const access = new RepositoryAccessService(db);
      for (const { id } of [repository, secret, { id: 'gone' }]) {
        const one = [];
        for (const userId of USERS)
          if (await access.canRead(id, userId)) one.push(userId);
        expect([...(await access.readersAmong(id, USERS))].sort()).toEqual(
          one.sort(),
        );
      }
      expect(await access.readersAmong(repository.id, [])).toEqual(new Set());
    });

    it('watches a repository for someone who creates or joins it, when they ask for that', async () => {
      const watch = (on: 'created' | 'joined') =>
        autoWatch(db, { userId: ALICE, repositoryId: repository.id, on });
      const level = async () => (await inbox.getWatch(app(ALICE))).level;
      await watch('created');
      expect(await level()).toBe('participating');
      await settings.update(ALICE, { autoWatchJoined: true });
      await watch('created');
      expect(await level()).toBe('participating');
      await watch('joined');
      expect(await level()).toBe('all');
      await inbox.setWatch(app(ALICE), { level: 'ignore' });
      await watch('joined');
      expect(await level()).toBe('ignore');
    });
  });

  it('notifies only those an edit newly mentions, once', async () => {
    const issue = await open('@ntf-alice look');
    const comment = await issues.createComment({
      ...ref(CAROL, issue.number),
      body: 'hm',
    });
    await outbox.drain();
    await db.delete(schema.notification);
    sendNotificationEmail.mockClear();

    await issues.updateIssue({
      ...ref(OWNER, issue.number),
      body: { body: '@ntf-alice and @ntf-bob look' },
    });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [BOB]: { reason: 'mentioned', eventType: 'issue.edited', unread: true },
    });
    expect(sendNotificationEmail.mock.calls).toEqual([
      [
        'ntf-bob@example.com',
        expect.objectContaining({
          template: 'thread-comment',
          context: expect.objectContaining({ edited: true }),
        }),
      ],
    ]);

    await db.delete(schema.notification);
    await issues.updateIssue({
      ...ref(OWNER, issue.number),
      body: { title: 'Bells', body: '@ntf-alice and @ntf-bob look again' },
    });
    await issues.updateIssue({
      ...ref(OWNER, issue.number),
      body: { title: 'Renamed' },
    });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({});

    await issues.updateComment({
      ...ref(CAROL, issue.number),
      commentId: comment.id,
      body: 'hm @ntf-alice',
    });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [ALICE]: {
        reason: 'mentioned',
        eventType: 'issue.comment_edited',
        unread: true,
      },
    });
  });

  it('never notifies or subscribes someone mentioned in a repository they cannot read', async () => {
    const hidden = await issues.createIssue({
      username: 'ntf-owner',
      repo: 'secret',
      requesterId: OWNER,
      body: { title: 'Hidden', body: '@ntf-alice' },
    });
    await outbox.drain();

    expect(await notified(hidden.id)).toEqual({});
    const subscribed = await db
      .select()
      .from(schema.issueSubscription)
      .where(
        and(
          eq(schema.issueSubscription.issueId, hidden.id),
          eq(schema.issueSubscription.userId, ALICE),
        ),
      );
    expect(subscribed).toEqual([]);
    expect(secret.visibility).toBe('private');
  });

  it('notifies about assigning, closing, reopening and merging', async () => {
    await collaborate(ALICE);
    const issue = await open(null, CAROL);
    await issues.setIssueAssignees({
      ...ref(OWNER, issue.number),
      usernames: ['ntf-alice'],
    });
    await outbox.drain();
    expect(await notified(issue.id)).toEqual({
      [ALICE]: {
        reason: 'assigned',
        eventType: 'issue.assigned',
        unread: true,
      },
      [CAROL]: { reason: 'author', eventType: 'issue.assigned', unread: true },
    });

    await issues.closeIssue(ref(OWNER, issue.number));
    await issues.reopenIssue(ref(OWNER, issue.number));
    await outbox.drain();
    expect(
      sendNotificationEmail.mock.calls
        .map(([, email]) => email.context.state ?? email.template)
        .slice(-4),
    ).toEqual(['closed', 'closed', 'reopened', 'reopened']);

    await closeIssue(db, { issueId: issue.id, actorId: OWNER, type: 'merged' });
    await outbox.drain();
    expect((await notified(issue.id))[CAROL]).toMatchObject({
      eventType: 'pull_request.merged',
    });
  });

  it('leaves webhook-only events out of the inbox', async () => {
    const issue = await open(null, CAROL);
    await outbox.drain();
    const before = await notified(issue.id);
    sendNotificationEmail.mockClear();

    await issues.updateIssue({
      ...ref(CAROL, issue.number),
      body: { title: 'Bell count', body: 'see this' },
    });
    await outbox.drain();

    expect(await notified(issue.id)).toEqual(before);
    expect(sendNotificationEmail).not.toHaveBeenCalled();
  });

  it('notifies about a review and a reply to one of its comments', async () => {
    const pull = await issues.open(
      {
        repository,
        title: 'Bell',
        body: null,
        authorId: OWNER,
        isPullRequest: true,
      },
      async (tx, row) => {
        await tx.insert(schema.pullRequest).values({
          issueId: row.id,
          baseRepositoryId: repository.id,
          baseRef: 'main',
          headRepositoryId: repository.id,
          headRef: 'bell',
          headSha: 'aaaa',
        });
      },
    );
    const [{ id: pullRequestId }] = await db
      .select({ id: schema.pullRequest.id })
      .from(schema.pullRequest)
      .where(eq(schema.pullRequest.issueId, pull.id));
    const [review] = await db
      .insert(schema.pullRequestReview)
      .values({
        pullRequestId,
        authorId: ALICE,
        state: 'changes_requested',
        body: 'Nearly.',
        commitSha: 'aaaa',
        submittedAt: new Date(),
      })
      .returning();
    const line = {
      pullRequestId,
      path: 'src/bell.tsx',
      side: 'additions' as const,
      line: 3,
      commitSha: 'aaaa',
    };
    const [comment] = await db
      .insert(schema.pullRequestReviewComment)
      .values({
        ...line,
        reviewId: review.id,
        authorId: ALICE,
        body: 'ask @ntf-carol',
      })
      .returning();
    const [replyReview] = await db
      .insert(schema.pullRequestReview)
      .values({
        pullRequestId,
        authorId: OWNER,
        state: 'commented',
        commitSha: 'aaaa',
        submittedAt: new Date(),
      })
      .returning();
    const [reply] = await db
      .insert(schema.pullRequestReviewComment)
      .values({
        ...line,
        reviewId: replyReview.id,
        inReplyToId: comment.id,
        authorId: OWNER,
        body: 'Done.',
      })
      .returning();
    await publishEvent(db, {
      type: 'pull_request.reviewed',
      repositoryId: repository.id,
      actorId: ALICE,
      payload: { issueId: pull.id, reviewId: review.id },
    });
    await outbox.drain();

    expect(await notified(pull.id)).toEqual({
      [OWNER]: {
        reason: 'author',
        eventType: 'pull_request.reviewed',
        unread: true,
      },
      [CAROL]: {
        reason: 'mentioned',
        eventType: 'pull_request.reviewed',
        unread: true,
      },
    });
    expect(sendNotificationEmail.mock.calls.at(-1)?.[1]).toMatchObject({
      template: 'thread-review',
      context: {
        state: 'changes_requested',
        body: 'Nearly.',
        commentCount: 1,
        path: '/ntf-owner/app/pull/1',
      },
    });

    sendNotificationEmail.mockClear();
    await publishEvent(db, {
      type: 'pull_request.review_commented',
      repositoryId: repository.id,
      actorId: OWNER,
      payload: { issueId: pull.id, commentId: reply.id },
    });
    await outbox.drain();
    expect(emailsTo().sort()).toEqual([
      ['ntf-alice@example.com', 'thread-comment'],
      ['ntf-carol@example.com', 'thread-comment'],
    ]);
    expect(sendNotificationEmail.mock.calls[0][1].context).toMatchObject({
      body: 'Done.',
      file: 'src/bell.tsx',
    });
  });

  it('emails only verified addresses, keeps line breaks out of the subject, and stops reading mentions after fifty', async () => {
    await db
      .update(schema.user)
      .set({ emailVerified: false })
      .where(eq(schema.user.id, BOB));
    const issue = await issues.createIssue({
      username: 'ntf-owner',
      repo: 'app',
      requesterId: OWNER,
      body: {
        title: 'Line\r\nBcc: everyone@example.com',
        body: '@ntf-alice @ntf-bob',
      },
    });
    await outbox.drain();

    expect(Object.keys(await notified(issue.id)).sort()).toEqual(
      [ALICE, BOB].sort(),
    );
    expect(emailsTo()).toEqual([['ntf-alice@example.com', 'thread-opened']]);
    expect(sendNotificationEmail.mock.calls[0][1].subject).toBe(
      '[ntf-owner/app] Line Bcc: everyone@example.com (#1)',
    );

    const crowd = Array.from(
      { length: 50 },
      (_, index) => `@ntf-ghost${index}`,
    ).join(' ');
    await issues.createComment({
      ...ref(OWNER, issue.number),
      body: `${crowd} @ntf-carol`,
    });
    await outbox.drain();
    expect((await notified(issue.id))[CAROL]).toBeUndefined();
  });

  it('pages a team only for its own organization, and only from a member', async () => {
    await db.insert(schema.organization).values({
      id: ORGANIZATION,
      name: 'Acme',
      slug: 'ntf-acme',
      createdAt: new Date(),
    });
    await db.insert(schema.member).values({
      id: 'member_ntf_owner',
      organizationId: ORGANIZATION,
      userId: OWNER,
      role: 'owner',
      createdAt: new Date(),
    });
    await db.insert(schema.team).values({
      id: 'team_ntf',
      name: 'Core Team',
      organizationId: ORGANIZATION,
      createdAt: new Date(),
    });
    await db.insert(schema.teamMember).values([
      { id: 'tm_ntf_alice', teamId: 'team_ntf', userId: ALICE },
      { id: 'tm_ntf_bob', teamId: 'team_ntf', userId: BOB },
    ]);
    await db
      .update(schema.repository)
      .set({ organizationId: ORGANIZATION })
      .where(eq(schema.repository.id, repository.id));
    const org = { username: 'ntf-acme', repo: 'app' };

    const fromMember = await issues.createIssue({
      ...org,
      requesterId: OWNER,
      body: { title: 'Team', body: '@ntf-acme/core-team and @other/core-team' },
    });
    const fromOutsider = await issues.createIssue({
      ...org,
      requesterId: CAROL,
      body: { title: 'Team', body: '@ntf-acme/core-team' },
    });
    await outbox.drain();

    expect(
      Object.values(await notified(fromMember.id)).map((row) => row.reason),
    ).toEqual(['team_mentioned', 'team_mentioned']);
    expect(await notified(fromOutsider.id)).toEqual({});
  });

  const openPull = (authorId: string) =>
    issues.open(
      {
        repository,
        title: 'Bell\nring',
        body: null,
        authorId,
        isPullRequest: true,
      },
      async (tx, row) => {
        await tx.insert(schema.pullRequest).values({
          issueId: row.id,
          baseRepositoryId: repository.id,
          baseRef: 'main',
          headRepositoryId: repository.id,
          headRef: 'bell',
          headSha: 'aaaa',
        });
      },
    );

  it('notifies a requested reviewer, subscribes them and says nothing about a removed request', async () => {
    const pull = await openPull(ALICE);
    await publishEvent(db, {
      type: 'pull_request.review_requested',
      repositoryId: repository.id,
      actorId: OWNER,
      payload: { issueId: pull.id, requestedUserId: BOB },
    });
    await outbox.drain();
    expect(await notified(pull.id)).toEqual({
      [BOB]: {
        reason: 'review_requested',
        eventType: 'pull_request.review_requested',
        unread: true,
      },
      [ALICE]: {
        reason: 'author',
        eventType: 'pull_request.review_requested',
        unread: true,
      },
    });
    const subscription = await db
      .select({ subscribed: schema.issueSubscription.subscribed })
      .from(schema.issueSubscription)
      .where(
        and(
          eq(schema.issueSubscription.issueId, pull.id),
          eq(schema.issueSubscription.userId, BOB),
        ),
      );
    expect(subscription).toEqual([{ subscribed: true }]);
    const calls = Object.fromEntries(
      sendNotificationEmail.mock.calls.map(([to, email]) => [to, email]),
    );
    expect(calls['ntf-bob@example.com']).toMatchObject({
      template: 'thread-review-requested',
      subject: '@ntf-owner requested your review on: Bell ring (#1)',
      context: { reviewer: 'ntf-bob' },
    });
    expect(calls['ntf-alice@example.com'].subject).toBe(
      '[ntf-owner/app] Bell ring (#1)',
    );

    sendNotificationEmail.mockClear();
    await publishEvent(db, {
      type: 'pull_request.review_request_removed',
      repositoryId: repository.id,
      actorId: OWNER,
      payload: { issueId: pull.id, requestedUserId: BOB },
    });
    await outbox.drain();
    expect(sendNotificationEmail).not.toHaveBeenCalled();
  });

  it('notifies every member of a requested team except the actor and the author', async () => {
    await db.insert(schema.organization).values({
      id: ORGANIZATION,
      name: 'Acme',
      slug: 'ntf-acme',
      createdAt: new Date(),
    });
    await db.insert(schema.team).values({
      id: 'team_ntf',
      name: 'Core Team',
      organizationId: ORGANIZATION,
      createdAt: new Date(),
    });
    await db.insert(schema.teamMember).values(
      [ALICE, BOB, CAROL].map((userId) => ({
        id: `tm_ntf_${userId}`,
        teamId: 'team_ntf',
        userId,
      })),
    );
    const pull = await openPull(ALICE);
    await publishEvent(db, {
      type: 'pull_request.review_requested',
      repositoryId: repository.id,
      actorId: CAROL,
      payload: { issueId: pull.id, requestedTeamId: 'team_ntf' },
    });
    await outbox.drain();
    expect(Object.keys(await notified(pull.id)).sort()).toEqual(
      [ALICE, BOB].sort(),
    );
    expect((await notified(pull.id))[BOB].reason).toBe('review_requested');
    expect((await notified(pull.id))[ALICE].reason).toBe('author');
  });

  it('skips a review request whose reviewer or team is gone', async () => {
    const pull = await openPull(ALICE);
    for (const payload of [
      { requestedUserId: 'user_gone' },
      { requestedTeamId: 'team_gone' },
      {},
    ]) {
      await publishEvent(db, {
        type: 'pull_request.review_requested',
        repositoryId: repository.id,
        actorId: OWNER,
        payload: { issueId: pull.id, ...payload },
      });
    }
    await outbox.drain();
    expect(await notified(pull.id)).toEqual({});
  });

  it('skips an event whose comment was deleted before it was handled', async () => {
    const issue = await open(null);
    const comment = await issues.createComment({
      ...ref(CAROL, issue.number),
      body: 'oops',
    });
    await issues.deleteComment({
      ...ref(CAROL, issue.number),
      commentId: comment.id,
    });
    await outbox.drain();

    expect(await notified(issue.id)).toEqual({});
  });

  it('lists, counts and marks the inbox, hiding threads the user can no longer read', async () => {
    const first = await open('@ntf-alice');
    const hidden = await issues.createIssue({
      username: 'ntf-owner',
      repo: 'secret',
      requesterId: OWNER,
      body: { title: 'Hidden', body: '@ntf-alice' },
    });
    await db.insert(schema.repositoryCollaborator).values({
      repositoryId: secret.id,
      userId: ALICE,
      role: 'read',
      acceptedAt: new Date(),
    });
    await issues.createComment({
      username: 'ntf-owner',
      repo: 'secret',
      number: hidden.number,
      requesterId: OWNER,
      body: '@ntf-alice now you can see this',
    });
    const second = await open('@ntf-alice again');
    await outbox.drain();

    const page = await inbox.list(ALICE, { limit: 2 });
    expect(page.notifications.map((row) => row.thread?.number)).toEqual([
      second.number,
      hidden.number,
    ]);
    expect(page.notifications[0]).toMatchObject({
      reason: 'mentioned',
      actorUsername: 'ntf-owner',
      unread: true,
      repository: { owner: 'ntf-owner', slug: 'app' },
      thread: { title: 'Bell', isPullRequest: false, state: 'open' },
    });
    const rest = await inbox.list(ALICE, {
      limit: 2,
      cursor: page.nextCursor ?? undefined,
    });
    expect(rest.notifications.map((row) => row.thread?.number)).toEqual([
      first.number,
    ]);
    expect(rest.nextCursor).toBeNull();
    await expect(inbox.unreadCount(ALICE)).resolves.toEqual({ count: 3 });

    await db
      .delete(schema.repositoryCollaborator)
      .where(eq(schema.repositoryCollaborator.userId, ALICE));
    await expect(inbox.unreadCount(ALICE)).resolves.toEqual({ count: 2 });

    await inbox.setUnread(ALICE, page.notifications[0].id, false);
    await expect(inbox.list(ALICE, { unread: true })).resolves.toMatchObject({
      notifications: [{ thread: { number: first.number } }],
    });
    await inbox.markAllRead(ALICE);
    await expect(inbox.unreadCount(ALICE)).resolves.toEqual({ count: 0 });
    await expect(
      inbox.setUnread(BOB, page.notifications[0].id, true),
    ).rejects.toThrow('Notification not found');
  });

  it('retries a failing event and sets it aside after five attempts', async () => {
    const failing = new OutboxService(
      db,
      {
        handle: () => Promise.reject(new Error('mail server on fire')),
      } as unknown as NotifierService,
      noWebhooks,
      noCodeownerRequests,
      noStaleApprovals,
      { pool },
    );
    const issue = await open(null);
    const pending = () =>
      db
        .select()
        .from(schema.outboxEvent)
        .where(eq(schema.outboxEvent.repositoryId, repository.id));

    await failing.drain();
    expect(
      (await pending()).find((event) => event.payload.issueId === issue.id),
    ).toMatchObject({
      attempts: 1,
      lastError: 'mail server on fire',
      processedAt: null,
    });

    for (let attempt = 2; attempt <= 5; attempt++) await failing.drain();
    const [event] = await pending();
    expect(event.attempts).toBe(5);
    expect(event.processedAt).not.toBeNull();
  });

  it('drains past a failing event in one run', async () => {
    const first = await open(null);
    for (let i = 0; i < 20; i++) await open(null);
    const flaky = new OutboxService(
      db,
      {
        handle: (event: { payload: { issueId?: string } }) =>
          event.payload.issueId === first.id
            ? Promise.reject(new Error('mail server on fire'))
            : Promise.resolve(),
      } as unknown as NotifierService,
      noWebhooks,
      noCodeownerRequests,
      noStaleApprovals,
      { pool },
    );

    await flaky.drain();
    const pending = await db
      .select()
      .from(schema.outboxEvent)
      .where(
        and(
          eq(schema.outboxEvent.repositoryId, repository.id),
          isNull(schema.outboxEvent.processedAt),
        ),
      );
    expect(pending).toMatchObject([{ attempts: 1 }]);
    expect(pending[0].payload.issueId).toBe(first.id);
  });

  it('drains on NOTIFY without polling', async () => {
    await outbox.onApplicationBootstrap();
    await outbox.drain(); // empty now, so only a NOTIFY can deliver the next event
    try {
      const issue = await open('@ntf-alice ping');
      await vi.waitFor(async () => {
        expect(await notified(issue.id)).toHaveProperty(ALICE);
      });
    } finally {
      await outbox.onApplicationShutdown();
    }
    // a listener handed back to the pool would still hear this and drain
    const drain = vi.spyOn(outbox, 'drain');
    for (let i = 0; i < 5; i++)
      await pool.query("select pg_notify('outbox', '')");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(drain).not.toHaveBeenCalled();
  });
});
