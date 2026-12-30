import { type Database, schema } from '@ghost/db';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, asc, eq, inArray, lt, lte, min, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { DATABASE } from '../../database/database.module.js';
import type { Transaction } from '../../lib/db/executor.js';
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
// A summary that cannot be sent this long after it was due is no longer worth sending.
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;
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
        this.sweeping = this.sweep()
          .catch((error: unknown) =>
            this.logger.error(
              `Sending held emails failed: ${errorMessage(error)}`,
            ),
          )
          .then(() => this.wakeForNext());
      },
      Math.max(0, time - Date.now()),
    );
  }

  private async wakeForNext() {
    const latest = Date.now() + MAX_WAIT_MS;
    const next = await this.db
      .select({ sendAt: min(schema.heldEmail.sendAt) })
      .from(schema.heldEmail)
      .then(
        ([row]) => row.sendAt?.getTime() ?? latest,
        () => latest,
      );
    // One already due failed just now, and waits its turn rather than being retried in a loop.
    this.wakeAt(next <= Date.now() ? latest : Math.min(next, latest));
  }

  async sweep(now = new Date()) {
    await this.db
      .delete(schema.heldEmail)
      .where(lt(schema.heldEmail.sendAt, new Date(now.getTime() - KEEP_MS)));
    const waiting = await this.db
      .selectDistinct({ userId: schema.heldEmail.userId })
      .from(schema.heldEmail)
      .where(lte(schema.heldEmail.sendAt, now));
    for (const { userId } of waiting) {
      try {
        await this.db.transaction((tx) => this.sendTo(tx, userId, now));
      } catch (error) {
        this.logger.warn(
          `Sending ${userId} held emails failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  /** Each address's rows go once its summary is sent, so one that fails is retried alone. */
  private async sendTo(tx: Transaction, userId: string, now: Date) {
    const held = await tx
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
          eq(schema.heldEmail.userId, userId),
          lte(schema.heldEmail.sendAt, now),
        ),
      )
      .orderBy(asc(schema.heldEmail.createdAt), asc(schema.heldEmail.id))
      // another instance sweeping at the same moment finds nothing left to send
      .for('update', { of: schema.heldEmail, skipLocked: true });
    if (held.length === 0) return;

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
    const unsent = new Set<string>();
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
          idempotencyKey: `digest:${emails[0].id}`,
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
      } catch (error) {
        this.logger.warn(
          `Sending ${userId} held emails failed: ${errorMessage(error)}`,
        );
        for (const { id } of emails) unsent.add(id);
      }
    }
    await tx.delete(schema.heldEmail).where(
      inArray(
        schema.heldEmail.id,
        held.map((email) => email.id).filter((id) => !unsent.has(id)),
      ),
    );
  }
}
