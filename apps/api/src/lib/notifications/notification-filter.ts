import { schema } from '@ghost/db';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

import type { NotificationFilterDTO } from '../../resources/notifications/dto/notification.dto.js';
import { sameName } from '../db/sql.js';
import { ownerNameOf } from '../repositories/access/repository-access.js';

const { notification, issueSubscription } = schema;

const tookPart = or(
  inArray(notification.reason, [
    'assigned',
    'mentioned',
    'team_mentioned',
    'review_requested',
    'author',
  ]),
  sql`exists (select 1 from ${issueSubscription} where ${issueSubscription.issueId} = ${notification.issueId} and ${issueSubscription.userId} = ${notification.userId} and ${issueSubscription.participating})`,
);

const REASONS = {
  participating: tookPart,
  mentioned: inArray(notification.reason, ['mentioned', 'team_mentioned']),
  assigned: eq(notification.reason, 'assigned'),
  review_requested: eq(notification.reason, 'review_requested'),
};

/** What narrows an inbox. The query joins each notification's repository and its owner. */
export function notificationFilter({
  repository,
  reason,
}: NotificationFilterDTO) {
  const [owner, slug] = repository?.split('/') ?? [];
  return and(
    reason && REASONS[reason],
    owner && slug
      ? and(
          sameName(ownerNameOf(schema.user, schema.organization), owner),
          sameName(schema.repository.slug, slug),
        )
      : undefined,
  );
}
