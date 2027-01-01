import type { components } from "@/lib/api/v1";

export type Notification = components["schemas"]["NotificationDTO"];
export type RepositoryWatch = components["schemas"]["RepositoryWatchDTO"];
export type WatchLevel = RepositoryWatch["level"];
export type WatchActivity = NonNullable<RepositoryWatch["activities"]>[number];
export type ThreadSubscriptionState =
  components["schemas"]["IssueSubscriptionDTO"];
export type NotificationSettings =
  components["schemas"]["NotificationSettingsDTO"];
export type EmailReason = NotificationSettings["emailReasons"][number];
export type EmailEvent = NotificationSettings["emailEvents"][number];

export const watchLevels = [
  "participating",
  "all",
  "custom",
  "ignore",
] as const satisfies readonly WatchLevel[];

export const watchActivities = [
  "issues",
  "pull_requests",
  "releases",
] as const satisfies readonly WatchActivity[];

export const emailReasons = [
  "assigned",
  "mentioned",
  "team_mentioned",
  "review_requested",
  "participating",
  "watching",
] as const satisfies readonly EmailReason[];

/** What the inbox can be narrowed to. */
export const notificationReasons = [
  "review_requested",
  "mentioned",
  "assigned",
  "participating",
] as const;

export const emailEvents = [
  "opened",
  "commented",
  "reviewed",
  "assigned",
  "closed",
  "released",
] as const satisfies readonly EmailEvent[];

export const UNREAD_COUNT_KEY = ["notifications", "unread-count"];
