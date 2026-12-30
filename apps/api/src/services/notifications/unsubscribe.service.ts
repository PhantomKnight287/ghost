import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, or, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import {
  type EmailReason,
  subscriptionOf,
  watchOf,
} from '../../lib/notifications/email-choice.js';
import { InvalidUnsubscribeTokenError } from '../../lib/notifications/notifications.errors.js';
import {
  signUnsubscribeToken,
  type UnsubscribeClaims,
  verifyUnsubscribeToken,
} from '../../lib/notifications/unsubscribe-token.js';

/** The unsubscribe button mail clients show, as RFC 8058 describes it. */
@Injectable()
export class UnsubscribeService {
  private readonly secret: string;
  private readonly apiUrl: string;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('BETTER_AUTH_SECRET');
    this.apiUrl = config
      .getOrThrow<string>('BETTER_AUTH_URL')
      .replace(/\/+$/, '');
  }

  headersFor(claims: UnsubscribeClaims) {
    const token = signUnsubscribeToken(this.secret, claims);
    return {
      'List-Unsubscribe': `<${this.apiUrl}/api/notifications/unsubscribe?token=${token}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  async unsubscribe(token: string) {
    const claims = verifyUnsubscribeToken(this.secret, token);
    if (!claims) throw new InvalidUnsubscribeTokenError();
    const { userId } = claims;
    if ('repositoryId' in claims) {
      await this.db
        .update(schema.repositoryWatch)
        .set({ email: false })
        .where(watchOf(userId, claims.repositoryId));
    } else if ('issueId' in claims) {
      await this.db
        .update(schema.issueSubscription)
        .set({ email: false })
        .where(subscriptionOf(userId, claims.issueId));
    } else {
      await this.turnOff(userId, claims.reasons);
    }
  }

  /** Takes the reasons out of the account's settings, and clears the watches and threads that asked for email over them. */
  private async turnOff(userId: string, reasons: EmailReason[]) {
    await this.db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(eq(schema.user.id, userId));
      // The account may be gone by the time an old email is clicked.
      if (!user) return;
      await tx
        .insert(schema.notificationSettings)
        .values({ userId })
        .onConflictDoNothing();
      const [settings] = await tx
        .select({ emailReasons: schema.notificationSettings.emailReasons })
        .from(schema.notificationSettings)
        .where(eq(schema.notificationSettings.userId, userId))
        .for('update');
      await tx
        .update(schema.notificationSettings)
        .set({
          emailReasons: settings.emailReasons.filter(
            (reason) => !reasons.includes(reason),
          ),
        })
        .where(eq(schema.notificationSettings.userId, userId));
      if (reasons.includes('watching')) {
        await tx
          .update(schema.repositoryWatch)
          .set({ email: null })
          .where(
            and(
              eq(schema.repositoryWatch.userId, userId),
              eq(schema.repositoryWatch.email, true),
            ),
          );
      }
      if (reasons.includes('watching')) {
        await tx
          .update(schema.issueSubscription)
          .set({ email: null })
          .where(
            and(
              eq(schema.issueSubscription.userId, userId),
              eq(schema.issueSubscription.participating, false),
              eq(schema.issueSubscription.email, true),
            ),
          );
      }
      if (reasons.includes('participating')) {
        // False rather than null: a repository watched with email would turn a thread without a choice back on.
        await tx
          .update(schema.issueSubscription)
          .set({ email: false })
          .where(
            and(
              eq(schema.issueSubscription.userId, userId),
              eq(schema.issueSubscription.participating, true),
              or(
                eq(schema.issueSubscription.email, true),
                sql`exists (select 1 from ${schema.issue} join ${schema.repositoryWatch} on ${schema.repositoryWatch.repositoryId} = ${schema.issue.repositoryId} where ${schema.issue.id} = ${schema.issueSubscription.issueId} and ${schema.repositoryWatch.userId} = ${userId} and ${schema.repositoryWatch.email})`,
              ),
            ),
          );
      }
    });
  }
}
