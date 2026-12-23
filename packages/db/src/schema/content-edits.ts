import { createId } from "@paralleldrive/cuid2";
import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

import { user } from "./auth.js";
import { repository } from "./repository.js";

export const contentEditTarget = pgEnum("content_edit_target", [
  "issue",
  "issue_comment",
  "review",
  "review_comment",
  "label",
  "release",
  "repository",
]);

/** One edit: `changes` holds the previous value of each field it changed. `targetId` has no foreign key since it can name any of seven tables, so whatever deletes a target forgets its edits in the same transaction. A deleted edit keeps its fields in `changes` with null values. */
export const contentEdit = pgTable(
  "content_edit",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `cedit_${createId()}`),
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    targetType: contentEditTarget().notNull(),
    targetId: text().notNull(),
    editorId: text().references(() => user.id, { onDelete: "set null" }),
    changes: jsonb().$type<Record<string, unknown>>().notNull(),
    editedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp({ withTimezone: true }),
    deletedById: text().references(() => user.id, { onDelete: "set null" }),
  },
  (t) => [
    index("content_edit_target_idx").on(t.targetId, t.editedAt),
  ],
);
