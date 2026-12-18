import { createId } from "@paralleldrive/cuid2";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { user } from "./auth.js";
import { pullRequest } from "./pull-requests.js";
import { repository } from "./repository.js";

/** An ordered chain of pull requests where each one's base is the previous one's head; `baseRef` is the bottom request's base. */
export const pullRequestStack = pgTable(
  "pull_request_stack",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `prs_${createId()}`),
    // Integer id for the GitHub compatibility layer (REST `id`), the same pattern as review ids.
    numericId: bigint({ mode: "number" })
      .generatedAlwaysAsIdentity()
      .notNull()
      .unique(),
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    number: integer().notNull(),
    baseRef: text().notNull(),
    createdById: text().references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pull_request_stack_repository_number_idx").on(
      t.repositoryId,
      t.number,
    ),
  ],
);

/** Position 1 is closest to the base; the unique pull request id keeps a request in at most one stack. */
export const pullRequestStackEntry = pgTable(
  "pull_request_stack_entry",
  {
    stackId: text()
      .references(() => pullRequestStack.id, { onDelete: "cascade" })
      .notNull(),
    pullRequestId: text()
      .references(() => pullRequest.id, { onDelete: "cascade" })
      .notNull()
      .unique(),
    position: integer().notNull(),
  },
  (t) => [
    uniqueIndex("pull_request_stack_entry_position_idx").on(
      t.stackId,
      t.position,
    ),
  ],
);

export const mergeRequestStatus = pgEnum("merge_request_status", [
  "pending",
  "merged",
  "failed",
]);

/** An asynchronous merge; the uuid is what the API returns, and `stackId` is cleared if the stack is deleted. */
export const pullRequestMergeRequest = pgTable(
  "pull_request_merge_request",
  {
    id: uuid().primaryKey().defaultRandom(),
    pullRequestId: text()
      .references(() => pullRequest.id, { onDelete: "cascade" })
      .notNull(),
    stackId: text().references(() => pullRequestStack.id, {
      onDelete: "set null",
    }),
    requesterId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),
    status: mergeRequestStatus().notNull().default("pending"),
    mergeMethod: text().notNull(),
    mergeAction: text().notNull(),
    expectedHeadSha: text().notNull(),
    bypassRules: boolean().notNull().default(false),
    // the merge commit, once merged
    sha: text(),
    // why it failed, once failed
    message: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // one in-flight merge per request
    uniqueIndex("pull_request_merge_request_pending_idx")
      .on(t.pullRequestId)
      .where(sql`${t.status} = 'pending'`),
  ],
);
