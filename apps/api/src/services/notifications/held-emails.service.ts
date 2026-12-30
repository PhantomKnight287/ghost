import { createHash } from 'node:crypto';

import { type Database, schema } from '@ghost/db';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  min,
  or,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DATABASE } from '../../database/database.module.js';
import { errorMessage } from '../../lib/error-message.js';
import { groupBy } from '../../lib/group-by.js';
import type { EventType } from '../../lib/events/events.js';
import {
  subscriptionOf,
  verifiedAddress,
  wantsEmail,
  watchOf,
} from '../../lib/notifications/email-choice.js';
import { repositoryFullNameOf } from '../../lib/repositories/access/repository-access.js';
import { MailService } from '../../mail/mail.service.js';
import { RepositoryAccessService } from '../git/repository-access/repository-access.service.js';
import { UnsubscribeService } from './unsubscribe.service.js';

// Longer than Railway's 10 idle minutes, so an API with nothing due can sleep. Also how late an email another instance held can be.
const MAX_WAIT_MS = 15 * 60 * 1000;
// A summary that cannot be sent this long after it was due is no longer worth sending, and an event is retried for far less.
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
// Longer than sending takes, so nobody else sends what is being sent.
const CLAIM_MS = 15 * 60 * 1000;
// One summary lists no more than this; the inbox has the rest.
const MAX_LISTED = 50;

const owner = alias(schema.user, 'owner');
const actor = alias(schema.user, 'actor');

/** Emails held for a digest or by quiet hours, sent as one summary per address once they are due. */
@Injectable()
export class HeldEmailsService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(HeldEmailsService.name);
  private timer?: NodeJS.Timeout;
  private due = Number.POSITIVE_INFINITY;
  private sweeping?: Promise<void>;
  private started = false;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
    private readonly mail: MailService,
    private readonly unsubscribe: UnsubscribeService,
  ) {}

  onApplicationBootstrap() {
    this.started = true;
    this.wakeAt(Date.now());
  }

  async onApplicationShutdown() {
    this.started = false;
    clearTimeout(this.timer);
    await this.sweeping;
  }

  async hold(email: typeof schema.heldEmail.$inferInsert) {
    await this.db.insert(schema.heldEmail).values(email).onConflictDoNothing();
    if (email.sendAt.getTime() < this.due) this.wakeAt(email.sendAt.getTime());
  }

  private wakeAt(time: number) {
    if (!this.started) return;
    clearTimeout(this.timer);
    this.due = time;
    this.timer = setTimeout(
      () => {
        const now = new Date();
        this.sweeping = this.sweep(now)
          .catch((error: unknown) =>
            this.logger.error(
              `Sending held emails failed: ${errorMessage(error)}`,
            ),
          )
          .then(() => this.wakeForNext(now));
      },
      Math.max(0, time - Date.now()),
    );
  }

  /** Whatever was due by `swept` and is still there failed, and waits its turn rather than being retried in a loop. */
  private async wakeForNext(swept: Date) {
    const latest = Date.now() + MAX_WAIT_MS;
    const next = await this.db
      .select({ sendAt: min(schema.heldEmail.sendAt) })
      .from(schema.heldEmail)
      .where(
        and(
          isNull(schema.heldEmail.settledAt),
          gt(schema.heldEmail.sendAt, swept),
        ),
      )
      .then(
        ([row]) => row.sendAt?.getTime() ?? latest,
        () => latest,
      );
    this.wakeAt(Math.min(next, latest));
  }

  async sweep(now = new Date()) {
    await this.db
      .delete(schema.heldEmail)
      .where(lt(schema.heldEmail.sendAt, new Date(now.getTime() - KEEP_MS)));
    const waiting = await this.db
      .selectDistinct({ userId: schema.heldEmail.userId })
      .from(schema.heldEmail)
      .where(
        and(
          isNull(schema.heldEmail.settledAt),
          lte(schema.heldEmail.sendAt, now),
        ),
      );
    for (const { userId } of waiting) {
      try {
        await this.sendTo(userId, now);
      } catch (error) {
        this.logger.warn(
          `Sending ${userId} held emails failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  /** Marks what is due as being sent, in one short statement: sending takes as long as the mail server does, and must hold no lock that marking the inbox read waits for. */
  private async claim(userId: string, now: Date) {
    const claimed = await this.db
      .update(schema.heldEmail)
      .set({ claimedUntil: new Date(Date.now() + CLAIM_MS) })
      .where(
        inArray(
          schema.heldEmail.id,
          this.db
            .select({ id: schema.heldEmail.id })
            .from(schema.heldEmail)
            .where(
              and(
                eq(schema.heldEmail.userId, userId),
                isNull(schema.heldEmail.settledAt),
                lte(schema.heldEmail.sendAt, now),
                or(
                  isNull(schema.heldEmail.claimedUntil),
                  lt(schema.heldEmail.claimedUntil, new Date()),
                ),
              ),
            )
            .for('update', { skipLocked: true }),
        ),
      )
      .returning({ id: schema.heldEmail.id });
    return claimed.map(({ id }) => id);
  }

  /** Each address's rows are settled as soon as its summary is sent, so neither a failure nor a crash at the next one sends it again. */
  private async sendTo(userId: string, now: Date) {
    const claimed = await this.claim(userId, now);
    if (claimed.length === 0) return;
    const held = await this.db
      .select({
        id: schema.heldEmail.id,
        issueId: schema.heldEmail.issueId,
        releaseId: schema.heldEmail.releaseId,
        eventType: schema.heldEmail.eventType,
        reason: schema.heldEmail.reason,
        address: verifiedAddress,
        repositoryId: schema.repository.id,
        repository: repositoryFullNameOf(
          owner,
          schema.organization,
          schema.repository,
        ),
        number: schema.issue.number,
        isPullRequest: schema.issue.isPullRequest,
        title: sql<string>`coalesce(${schema.issue.title}, ${schema.release.name}, ${schema.release.tagName})`,
        tagName: schema.release.tagName,
        isDraft: schema.release.isDraft,
        actor: sql<string>`coalesce(${actor.username}, 'Someone')`,
        unread: schema.notification.unread,
        subscription: schema.issueSubscription,
        watch: schema.repositoryWatch,
        settings: schema.notificationSettings,
      })
      .from(schema.heldEmail)
      .innerJoin(schema.user, eq(schema.user.id, schema.heldEmail.userId))
      .leftJoin(schema.issue, eq(schema.issue.id, schema.heldEmail.issueId))
      .leftJoin(
        schema.release,
        eq(schema.release.id, schema.heldEmail.releaseId),
      )
      .innerJoin(
        schema.repository,
        eq(
          schema.repository.id,
          sql`coalesce(${schema.issue.repositoryId}, ${schema.release.repositoryId})`,
        ),
      )
      .innerJoin(owner, eq(owner.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .leftJoin(actor, eq(actor.id, schema.heldEmail.actorId))
      .leftJoin(
        schema.notification,
        and(
          eq(schema.notification.userId, userId),
          sql`(${schema.notification.issueId} = ${schema.heldEmail.issueId} or ${schema.notification.releaseId} = ${schema.heldEmail.releaseId})`,
        ),
      )
      .leftJoin(
        schema.issueSubscription,
        subscriptionOf(userId, schema.issue.id),
      )
      .leftJoin(schema.repositoryWatch, watchOf(userId, schema.repository.id))
      .leftJoin(
        schema.notificationSettings,
        eq(schema.notificationSettings.userId, userId),
      )
      .leftJoin(
        schema.notificationAddress,
        and(
          eq(schema.notificationAddress.userId, userId),
          eq(
            schema.notificationAddress.organizationId,
            schema.repository.organizationId,
          ),
        ),
      )
      .leftJoin(
        schema.userEmail,
        eq(schema.userEmail.id, schema.notificationAddress.emailId),
      )
      .where(
        and(
          inArray(schema.heldEmail.id, claimed),
          // Read in the inbox since it was claimed. Later activity may have made the entry unread again already.
          isNull(schema.heldEmail.settledAt),
        ),
      )
      .orderBy(asc(schema.heldEmail.createdAt), asc(schema.heldEmail.id));

    const readable = new Map<string, boolean>();
    for (const { repositoryId } of held) {
      if (!readable.has(repositoryId))
        readable.set(
          repositoryId,
          await this.access.canRead(repositoryId, userId),
        );
    }
    // Choices and access may have changed since, a release may be a draft again, and what was read in the inbox is no longer news.
    const news = held.filter(
      (email) =>
        email.address &&
        email.unread &&
        !email.isDraft &&
        readable.get(email.repositoryId) &&
        wantsEmail(email, email.reason, email.eventType as EventType),
    );
    const wanted = new Set(news.map(({ id }) => id));
    await this.settle(claimed.filter((id) => !wanted.has(id)));
    const byAddress = groupBy(news, (email) => email.address ?? '');
    for (const [address, emails] of byAddress) {
      const reasons = [...new Set(emails.map((email) => email.reason))];
      const threads = groupBy(
        emails,
        (email) => email.issueId ?? email.releaseId,
      );
      try {
        await this.mail.sendNotificationEmail(address, {
          template: 'digest',
          threadId: emails[0].id,
          // Of everything in it: a summary sent again with more to say must not pass for the first.
          idempotencyKey: `digest:${createHash('sha256')
            .update(emails.map(({ id }) => id).join())
            .digest('hex')}`,
          subject: `${threads.size} ${threads.size === 1 ? 'update' : 'updates'} on Ghost`,
          headers: this.unsubscribe.headersFor({ userId, reasons }),
          context: {
            threads: [...threads.values()]
              .slice(0, MAX_LISTED)
              .map((events) => ({
                repository: events[0].repository,
                number: events[0].number,
                title: events[0].title,
                path: events[0].tagName
                  ? `/${events[0].repository}/releases/tag/${encodeURIComponent(events[0].tagName)}`
                  : `/${events[0].repository}/${events[0].isPullRequest ? 'pull' : 'issues'}/${events[0].number}`,
                events: events.map(({ actor, eventType }) => ({
                  actor,
                  eventType,
                })),
                reasons: [...new Set(events.map(({ reason }) => reason))],
              })),
            unlisted: Math.max(0, threads.size - MAX_LISTED),
          },
        });
        await this.settle(emails.map(({ id }) => id));
      } catch (error) {
        this.logger.warn(
          `Sending ${userId} held emails failed: ${errorMessage(error)}`,
        );
        await this.db
          .update(schema.heldEmail)
          .set({ claimedUntil: null })
          .where(
            inArray(
              schema.heldEmail.id,
              emails.map(({ id }) => id),
            ),
          );
      }
    }
  }

  private async settle(ids: string[]) {
    if (ids.length === 0) return;
    await this.db
      .update(schema.heldEmail)
      .set({ settledAt: new Date() })
      .where(inArray(schema.heldEmail.id, ids));
  }
}
