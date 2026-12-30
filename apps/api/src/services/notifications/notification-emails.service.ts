import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { errorMessage } from '../../lib/error-message.js';
import type { StoredEvent } from '../../lib/events/events.js';
import {
  emailReasonOf,
  type NotificationReason,
  subscriptionOf,
  verifiedAddress,
  wantsEmail,
  watchOf,
} from '../../lib/notifications/email-choice.js';
import { heldUntil } from '../../lib/notifications/email-schedule.js';
import {
  MailService,
  type NotificationTemplate,
} from '../../mail/mail.service.js';
import { HeldEmailsService } from './held-emails.service.js';
import { UnsubscribeService } from './unsubscribe.service.js';

/** What a notification is about: a thread or a release, exactly one of the ids. */
export interface NotificationSubject {
  issueId: string | null;
  releaseId: string | null;
  repositoryId: string;
  organizationId: string | null;
}

export interface NotificationEmail {
  template: NotificationTemplate;
  subject: (reason: NotificationReason, actor: string) => string;
  context: Record<string, unknown>;
}

/** Decides which of an event's recipients are emailed, where, and whether now or later. */
@Injectable()
export class NotificationEmailsService {
  private readonly logger = new Logger(NotificationEmailsService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly mail: MailService,
    private readonly held: HeldEmailsService,
    private readonly unsubscribe: UnsubscribeService,
  ) {}

  /** Only to verified addresses, so nobody can sign up with someone else's address and have Ghost mail them. Best effort: a failed send is logged and skipped. */
  async send(
    event: StoredEvent,
    about: NotificationSubject,
    recipients: Map<string, NotificationReason>,
    email: NotificationEmail,
  ) {
    const now = new Date();
    const [people, actor] = await Promise.all([
      this.peopleAmong([...recipients.keys()], about, event.id),
      this.usernameOf(event.actorId),
    ]);
    for (const person of people) {
      const reason = recipients.get(person.id);
      // Held when this event was first handled, and perhaps sent since: this is a retry.
      if (person.heldId) continue;
      if (!person.address || !reason) continue;
      const emailReason = emailReasonOf(reason, person.subscription);
      if (!wantsEmail(person, emailReason, event.type)) continue;

      const sendAt = heldUntil(
        person.settings ?? schema.defaultNotificationSettings,
        { digested: emailReason === 'watching', now },
      );
      if (sendAt) {
        await this.held.hold({
          userId: person.id,
          issueId: about.issueId,
          releaseId: about.releaseId,
          eventId: event.id,
          eventType: event.type,
          actorId: event.actorId,
          reason: emailReason,
          sendAt,
        });
        continue;
      }

      const follows =
        emailReason === 'participating' || emailReason === 'watching';
      try {
        await this.mail.sendNotificationEmail(person.address, {
          template: email.template,
          threadId: about.issueId ?? about.releaseId ?? event.id,
          idempotencyKey: `${event.id}:${person.id}`,
          subject: email.subject(reason, actor),
          headers: this.unsubscribe.headersFor({
            userId: person.id,
            ...(!follows
              ? { reasons: [emailReason] }
              : person.subscription
                ? { issueId: person.subscription.issueId }
                : { repositoryId: about.repositoryId }),
          }),
          context: { ...email.context, reason, actor },
        });
      } catch (error) {
        this.logger.warn(
          `Emailing ${person.id} about ${event.type} ${event.id} failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  /** Each user with the address this repository's email goes to, and every choice that bears on it. */
  private peopleAmong(
    userIds: string[],
    about: NotificationSubject,
    eventId: string,
  ) {
    return this.db
      .select({
        id: schema.user.id,
        address: verifiedAddress,
        subscription: schema.issueSubscription,
        watch: schema.repositoryWatch,
        settings: schema.notificationSettings,
        heldId: schema.heldEmail.id,
      })
      .from(schema.user)
      .leftJoin(
        schema.issueSubscription,
        about.issueId
          ? subscriptionOf(schema.user.id, about.issueId)
          : sql`false`,
      )
      .leftJoin(
        schema.repositoryWatch,
        watchOf(schema.user.id, about.repositoryId),
      )
      .leftJoin(
        schema.notificationSettings,
        eq(schema.notificationSettings.userId, schema.user.id),
      )
      .leftJoin(
        schema.notificationAddress,
        about.organizationId
          ? and(
              eq(schema.notificationAddress.userId, schema.user.id),
              eq(
                schema.notificationAddress.organizationId,
                about.organizationId,
              ),
            )
          : sql`false`,
      )
      .leftJoin(
        schema.userEmail,
        eq(schema.userEmail.id, schema.notificationAddress.emailId),
      )
      .leftJoin(
        schema.heldEmail,
        and(
          eq(schema.heldEmail.userId, schema.user.id),
          eq(schema.heldEmail.eventId, eventId),
        ),
      )
      .where(inArray(schema.user.id, userIds));
  }

  private async usernameOf(userId: string | null) {
    if (!userId) return 'Someone';
    const [user] = await this.db
      .select({ username: schema.user.username })
      .from(schema.user)
      .where(eq(schema.user.id, userId));
    return user?.username ?? 'Someone';
  }
}
