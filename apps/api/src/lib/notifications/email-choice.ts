import { schema } from '@ghost/db';
import { and, eq, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type { EventType } from '../events/events.js';

export type NotificationReason =
  (typeof schema.notificationReason.enumValues)[number];
export type EmailReason = (typeof schema.emailReasons)[number];
export type EmailEvent = (typeof schema.emailEvents)[number];

/** Which `email_events` setting covers each event that reaches followers. */
const EVENT_SETTINGS: Partial<Record<EventType, EmailEvent>> = {
  'issue.opened': 'opened',
  'issue.labeled': 'opened',
  'issue.commented': 'commented',
  'pull_request.reviewed': 'reviewed',
  'pull_request.review_commented': 'reviewed',
  'issue.assigned': 'assigned',
  'pull_request.review_requested': 'assigned',
  'issue.closed': 'closed',
  'issue.reopened': 'closed',
  'pull_request.merged': 'closed',
  'release.published': 'released',
};

type Settings = {
  emailReasons: readonly EmailReason[];
  emailEvents: readonly EmailEvent[];
};
type Subscription = {
  subscribed: boolean;
  participating: boolean;
  email: boolean | null;
  mute: (typeof schema.threadMute.enumValues)[number] | null;
  mutedUntil: Date | null;
};
type Watch = {
  level: (typeof schema.repositoryWatchLevel.enumValues)[number];
  email: boolean | null;
  emailEvents: readonly EmailEvent[] | null;
};

/** Each is null where the user has no such row. */
export interface Following {
  subscription: Subscription | null;
  watch: Watch | null;
  settings: Settings | null;
}

/** Whether following a repository, or a thread in it, emails the user where neither says so itself. */
export function emailDefault({
  subscription,
  watch,
  settings,
}: Following): boolean {
  const { emailReasons } = settings ?? schema.defaultNotificationSettings;
  const participates = subscription?.participating ?? false;
  if (participates && emailReasons.includes('participating')) return true;
  return watch?.email ?? (!participates && emailReasons.includes('watching'));
}

/** Whether a mute is on now: one until a date ends by itself. */
export function isMuted({ mute, mutedUntil }: Subscription) {
  return mute === 'date'
    ? mutedUntil !== null && mutedUntil > new Date()
    : mute !== null;
}

/** The setting that decides on an email sent for `reason`: a direct reason is its own, and following splits on whether the user took part. */
export function emailReasonOf(
  reason: NotificationReason,
  subscription: Subscription | null,
): EmailReason {
  if (reason !== 'author' && reason !== 'subscribed' && reason !== 'watching')
    return reason;
  return subscription?.participating ? 'participating' : 'watching';
}

/** Whether the user wants an email about `eventType`, given what they chose for the thread, the repository and their account. */
export function wantsEmail(
  following: Following,
  reason: EmailReason,
  eventType: EventType,
): boolean {
  const { subscription, watch } = following;
  const settings = following.settings ?? schema.defaultNotificationSettings;
  if (watch?.level === 'ignore') return false;
  if (reason !== 'participating' && reason !== 'watching')
    return settings.emailReasons.includes(reason);

  const follows = subscription
    ? subscription.subscribed && !isMuted(subscription)
    : watch !== null;
  const event = EVENT_SETTINGS[eventType];
  const events: readonly EmailEvent[] =
    watch?.emailEvents ?? settings.emailEvents;
  return (
    follows &&
    (subscription?.email ?? emailDefault(following)) &&
    (!event || events.includes(event))
  );
}

/** One user's `issue_subscription` row, as a condition or a join. */
export function subscriptionOf(
  userId: string | AnyPgColumn,
  issueId: string | AnyPgColumn,
) {
  return and(
    eq(schema.issueSubscription.userId, userId),
    eq(schema.issueSubscription.issueId, issueId),
  );
}

/** One user's `repository_watch` row, as a condition or a join. */
export function watchOf(
  userId: string | AnyPgColumn,
  repositoryId: string | AnyPgColumn,
) {
  return and(
    eq(schema.repositoryWatch.userId, userId),
    eq(schema.repositoryWatch.repositoryId, repositoryId),
  );
}

/** Where the user is emailed, given `user_email` joined to the address chosen for the organization. Null when neither it nor the account's address is verified. */
export const verifiedAddress = sql<
  string | null
>`coalesce(case when ${schema.userEmail.verified} then ${schema.userEmail.email} end, case when ${schema.user.emailVerified} then ${schema.user.email} end)`;
