import { Module } from '@nestjs/common';

import { CodeownerRequestsService } from '../../services/codeowners/codeowner-requests.service.js';
import { CodeownersService } from '../../services/codeowners/codeowners.service.js';
import { OutboxService } from '../../services/events/outbox.service.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import { HeldEmailsService } from '../../services/notifications/held-emails.service.js';
import { NotificationEmailsService } from '../../services/notifications/notification-emails.service.js';
import { NotifierService } from '../../services/notifications/notifier.service.js';
import { UnsubscribeService } from '../../services/notifications/unsubscribe.service.js';
import { StaleApprovalsService } from '../../services/rulesets/stale-approvals.service.js';
import { WebhookFanoutService } from '../../services/webhooks/webhook-fanout.service.js';
import { IssuesModule } from '../issues/issues.module.js';
import { PullRequestsModule } from '../pull-requests/pull-requests.module.js';
import { NotificationSettingsController } from './notification-settings.controller.js';
import { NotificationSettingsService } from './notification-settings.service.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { SubscriptionsController } from './subscriptions.controller.js';
import { UnsubscribeController } from './unsubscribe.controller.js';

@Module({
  imports: [IssuesModule, PullRequestsModule],
  controllers: [
    // Before NotificationsController, whose `PATCH :id` would take `settings` for an id.
    NotificationSettingsController,
    NotificationsController,
    SubscriptionsController,
    UnsubscribeController,
  ],
  providers: [
    CodeownerRequestsService,
    CodeownersService,
    HeldEmailsService,
    NotificationEmailsService,
    NotificationSettingsService,
    NotificationsService,
    NotifierService,
    OutboxService,
    RepositoryAccessService,
    StaleApprovalsService,
    UnsubscribeService,
    WebhookFanoutService,
  ],
})
export class NotificationsModule {}
