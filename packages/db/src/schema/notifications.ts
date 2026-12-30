import { createId } from "@paralleldrive/cuid2";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organization, user, userEmail } from "./auth.js";
import { issue, label } from "./issues.js";
import { release } from "./releases.js";
import { repository } from "./repository.js";

/** A repository event, written in the same transaction as the change and handed to every consumer once it commits. `type` is text, not an enum, so a new kind needs no migration. */
export const outboxEvent = pgTable(
  "outbox_event",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `evt_${createId()}`),
    type: text().notNull(),
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    actorId: text().references(() => user.id, {
      onDelete: "set null",
    }),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),

    attempts: integer().notNull().default(0),
    lastError: text(),

    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("outbox_event_pending_idx")
      .on(t.createdAt, t.id)
      .where(sql`${t.processedAt} is null`),
  ],
);

export const notificationReason = pgEnum("notification_reason", [
  "assigned",
  "mentioned",
  "team_mentioned",
  "author",
  "subscribed",
  "watching",
  "review_requested",
]);

/** One row per user and thread, or release; later activity on a thread bumps the same row back to unread. */
export const notification = pgTable(
  "notification",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `ntf_${createId()}`),
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    // Exactly one of the two is set.
    issueId: text().references(() => issue.id, { onDelete: "cascade" }),
    releaseId: text().references(() => release.id, { onDelete: "cascade" }),
    reason: notificationReason().notNull(),
    // the latest event on the thread, and who caused it
    eventType: text().notNull(),
    actorId: text().references(() => user.id, {
      onDelete: "set null",
    }),
    unread: boolean().notNull().default(true),

    // milliseconds, the precision of the inbox cursor that pages on it
    updatedAt: timestamp({ withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("notification_user_issue_idx").on(t.userId, t.issueId),
    uniqueIndex("notification_user_release_idx").on(t.userId, t.releaseId),
    index("notification_release_idx").on(t.releaseId),
    check(
      "notification_subject_check",
      sql`num_nonnulls(${t.issueId}, ${t.releaseId}) = 1`,
    ),
    index("notification_user_updated_idx").on(t.userId, t.updatedAt),
  ],
);

/** What ends a muted thread's silence. */
export const threadMute = pgEnum("thread_mute", ["mention", "close", "date"]);

/** `subscribed = false` is an explicit unsubscribe, which outlasts the automatic subscription that commenting would otherwise add back. */
export const issueSubscription = pgTable(
  "issue_subscription",
  {
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    issueId: text()
      .references(() => issue.id, { onDelete: "cascade" })
      .notNull(),
    subscribed: boolean().notNull(),
    // Whether the user took part in the thread (opened it, commented, was mentioned or assigned) rather than only following it. True unless said otherwise: rows from before the column, or from an API that does not know it, were all emailed, and stay so.
    participating: boolean().notNull().default(true),
    // Null follows the account's settings: `participating` for a participant, else whatever watching the repository does.
    email: boolean(),
    // Set while activity stays out of the inbox too; mentions and assignments still notify.
    mute: threadMute(),
    // When a `date` mute ends.
    mutedUntil: timestamp({ withTimezone: true }),

    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.issueId] }),
    index("issue_subscription_issue_idx").on(t.issueId),
  ],
);

// No row means participating: notified only about threads the user takes part in.
export const repositoryWatchLevel = pgEnum("repository_watch_level", [
  "all",
  "ignore",
  "custom",
]);

export const watchActivities = ["issues", "pull_requests", "releases"] as const;

/** Why an email is sent, as settings name it. The last two cover following a thread the user took part in, and one they did not or a watched repository. */
export const emailReasons = [
  "assigned",
  "mentioned",
  "team_mentioned",
  "review_requested",
  "participating",
  "watching",
] as const;

/** What a follower is emailed about. */
export const emailEvents = [
  "opened",
  "commented",
  "reviewed",
  "assigned",
  "closed",
  "released",
] as const;

export const emailDigest = pgEnum("email_digest", ["off", "hourly", "daily"]);

/** What an account without a `notification_settings` row has. */
export const defaultNotificationSettings: {
  emailReasons: (typeof emailReasons)[number][];
  emailEvents: (typeof emailEvents)[number][];
  digest: (typeof emailDigest.enumValues)[number];
  digestHour: number;
  quietStart: number | null;
  quietEnd: number | null;
  timeZone: string;
  autoWatchCreated: boolean;
  autoWatchJoined: boolean;
} = {
  emailReasons: emailReasons.filter((reason) => reason !== "watching"),
  emailEvents: [...emailEvents],
  digest: "off",
  digestHour: 8,
  quietStart: null,
  quietEnd: null,
  timeZone: "UTC",
  autoWatchCreated: false,
  autoWatchJoined: false,
};

export const repositoryWatch = pgTable(
  "repository_watch",
  {
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    level: repositoryWatchLevel().notNull(),
    // Null follows the account's `watching` email reason. Only `all` and `custom` set this and the columns below.
    email: boolean(),
    // Null follows the account's `email_events`.
    emailEvents: text({ enum: emailEvents }).array(),
    // What a `custom` watch hears about.
    activities: text({ enum: watchActivities }).array(),

    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.repositoryId] }),
    index("repository_watch_repository_idx").on(t.repositoryId),
  ],
);

/** Narrows a `custom` watch to threads carrying one of these labels. None means every thread. */
export const repositoryWatchLabel = pgTable(
  "repository_watch_label",
  {
    userId: text().notNull(),
    repositoryId: text().notNull(),
    labelId: text()
      .references(() => label.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.repositoryId, t.labelId] }),
    // Named, since the generated name is over Postgres's 63 characters.
    foreignKey({
      name: "repository_watch_label_watch_fk",
      columns: [t.userId, t.repositoryId],
      foreignColumns: [repositoryWatch.userId, repositoryWatch.repositoryId],
    }).onDelete("cascade"),
    index("repository_watch_label_label_idx").on(t.labelId),
  ],
);

/** No row means every default below. */
export const notificationSettings = pgTable(
  "notification_settings",
  {
    userId: text()
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    emailReasons: text({ enum: emailReasons })
      .array()
      .notNull()
      .default(defaultNotificationSettings.emailReasons),
    emailEvents: text({ enum: emailEvents })
      .array()
      .notNull()
      .default(defaultNotificationSettings.emailEvents),
    // Gathers email about what the user watches; everything else is sent at once.
    digest: emailDigest().notNull().default(defaultNotificationSettings.digest),
    // Hours on the clock of `timeZone`, 0 to 23.
    digestHour: integer()
      .notNull()
      .default(defaultNotificationSettings.digestHour),
    quietStart: integer(),
    quietEnd: integer(),
    timeZone: text().notNull().default(defaultNotificationSettings.timeZone),
    autoWatchCreated: boolean()
      .notNull()
      .default(defaultNotificationSettings.autoWatchCreated),
    autoWatchJoined: boolean()
      .notNull()
      .default(defaultNotificationSettings.autoWatchJoined),
  },
  (t) => [
    check(
      "notification_settings_quiet_check",
      sql`(${t.quietStart} is null) = (${t.quietEnd} is null)`,
    ),
  ],
);

/** Which of the user's extra addresses an organization's repositories email. No row means the account's address, which is also where a removed address falls back to. */
export const notificationAddress = pgTable(
  "notification_address",
  {
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    organizationId: text()
      .references(() => organization.id, { onDelete: "cascade" })
      .notNull(),
    emailId: text()
      .references(() => userEmail.id, { onDelete: "cascade" })
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.organizationId] })],
);

/** An email held for a digest or by quiet hours. Those due together go out as one summary, written from the rows as they are then. */
export const heldEmail = pgTable(
  "held_email",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `held_${createId()}`),
    userId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    // Exactly one of the two is set, as on `notification`.
    issueId: text().references(() => issue.id, { onDelete: "cascade" }),
    releaseId: text().references(() => release.id, { onDelete: "cascade" }),
    eventId: text().notNull(),
    eventType: text().notNull(),
    actorId: text().references(() => user.id, { onDelete: "set null" }),
    reason: text({ enum: emailReasons }).notNull(),
    sendAt: timestamp({ withTimezone: true }).notNull(),
    // While in the future, an instance is sending it. One that died lets go by itself.
    claimedUntil: timestamp({ withTimezone: true }),
    // When it was sent, or no longer had to be. The row stays for a while, so a retried event sends nothing again.
    settledAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // a retried event holds no second email
    uniqueIndex("held_email_user_event_idx").on(t.userId, t.eventId),
    index("held_email_send_idx")
      .on(t.sendAt)
      .where(sql`${t.settledAt} is null`),
    index("held_email_issue_idx").on(t.issueId),
    index("held_email_release_idx").on(t.releaseId),
    check(
      "held_email_subject_check",
      sql`num_nonnulls(${t.issueId}, ${t.releaseId}) = 1`,
    ),
  ],
);
