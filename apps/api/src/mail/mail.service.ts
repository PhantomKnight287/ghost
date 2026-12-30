import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailerService } from '@nestjs-modules/mailer';
import { sql } from 'drizzle-orm';

import { DATABASE } from '../database/database.module.js';

export type NotificationTemplate =
  | 'thread-opened'
  | 'thread-comment'
  | 'thread-review'
  | 'thread-review-requested'
  | 'thread-assigned'
  | 'thread-state'
  | 'thread-labeled'
  | 'release-published'
  | 'digest';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  /** Auth forms live in the web app, so every link in an email points there. */
  private readonly appUrl: string;
  /** `DELIVERY_EMAIL=queue` hands thread emails to apps/delivery, which retries them; otherwise they are sent inline, best effort. */
  private readonly queue: boolean;

  constructor(
    private readonly mailer: MailerService,
    config: ConfigService,
    @Inject(DATABASE) private readonly db: Database,
  ) {
    this.appUrl = config.get<string>('WEB_APP_URL') ?? 'http://localhost:3000';
    this.queue = config.get<string>('DELIVERY_EMAIL') === 'queue';
  }

  async sendVerificationEmail(
    to: string,
    context: { name?: string; verifyUrl: string },
  ): Promise<void> {
    await this.send(to, 'Verify your email', 'verify-email', context);
  }

  async sendVerifyAliasEmail(
    to: string,
    context: { name?: string; verifyUrl: string },
  ): Promise<void> {
    await this.send(to, 'Confirm your email address', 'verify-alias', context);
  }

  async sendChangeEmailEmail(
    to: string,
    context: { name?: string; newEmail: string; approveUrl: string },
  ): Promise<void> {
    await this.send(
      to,
      'Approve your new email address',
      'change-email',
      context,
    );
  }

  async sendResetPasswordEmail(
    to: string,
    context: { name?: string; resetUrl: string },
  ): Promise<void> {
    await this.send(to, 'Reset your password', 'reset-password', context);
  }

  async sendOrganizationInvitationEmail(
    to: string,
    context: {
      inviter: string;
      organization: string;
      role: string;
      acceptUrl: string;
    },
  ): Promise<void> {
    await this.send(
      to,
      `${context.inviter} invited you to join ${context.organization}`,
      'organization-invitation',
      context,
    );
  }

  async sendRepositoryInvitationEmail(
    to: string,
    context: {
      name?: string;
      inviter: string;
      repository: string;
      role: string;
    },
  ): Promise<void> {
    await this.send(
      to,
      `${context.inviter} invited you to ${context.repository}`,
      'repository-invitation',
      { ...context, invitationsUrl: `${this.appUrl}/dashboard` },
    );
  }

  /** `owner` is `owner/repo` or an organization's slug, which is also where its settings live. */
  async sendWebhookDisabledEmail(
    to: string,
    context: {
      name: string;
      owner: string;
      url: string;
      reason: string;
      /** Where its owner turns it back on, from the web app's root. */
      settingsPath: string;
    },
  ): Promise<void> {
    await this.send(
      to,
      `A webhook on ${context.owner} was turned off`,
      'webhook-disabled',
      {
        ...context,
        settingsUrl: `${this.appUrl}${context.settingsPath}`,
      },
    );
  }

  /** Every email about one issue, pull request or release names the same thread in `References`, so mail clients file them as one conversation. */
  async sendNotificationEmail(
    to: string,
    {
      template,
      threadId,
      subject,
      context,
      idempotencyKey,
      ...email
    }: {
      template: NotificationTemplate;
      threadId: string;
      subject: string;
      context: Record<string, unknown>;
      headers: Record<string, string>;
      /** The same key enqueues once, so a retried outbox event sends no duplicate. */
      idempotencyKey: string;
    },
  ): Promise<void> {
    const headers = {
      ...email.headers,
      References: `<${threadId}@${new URL(this.appUrl).hostname}>`,
    };
    if (!this.queue) {
      await this.send(to, subject, template, context, headers);
      return;
    }
    // React and its email renderer are loaded by the first email, not at boot.
    const { renderNotificationEmail } = await import(
      './render-notification-email.js'
    );
    const { html, text } = await renderNotificationEmail(template, {
      ...context,
      appUrl: this.appUrl,
    });
    await this.db
      .insert(schema.deliveryJob)
      .values({
        kind: 'email',
        idempotencyKey: `email:${idempotencyKey}`,
        payload: { to, subject, html, text, headers },
      })
      .onConflictDoNothing();
    await this.db.execute(sql`NOTIFY delivery`);
    this.logger.log(`Queued "${template}" to ${to}`);
  }

  private async send(
    to: string,
    subject: string,
    template: string,
    context: Record<string, unknown>,
    headers: Record<string, string> = {},
  ): Promise<void> {
    await this.mailer.sendMail({
      to,
      subject,
      template,
      context: { ...context, appUrl: this.appUrl },
      headers,
    });
    this.logger.log(`Sent "${template}" to ${to}`);
  }
}
