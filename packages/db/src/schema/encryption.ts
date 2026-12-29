import { createId } from "@paralleldrive/cuid2";
import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { organization } from "./auth.js";
import { repository } from "./repository.js";

/** The key a repository's or organization's secrets are encrypted with, itself encrypted with the master key `masterKeyId` names (docs/0049). */
export const dataKey = pgTable(
  "data_key",
  {
    id: text()
      .primaryKey()
      .$defaultFn(() => `dek_${createId()}`),
    repositoryId: text()
      .unique()
      .references(() => repository.id, { onDelete: "cascade" }),
    organizationId: text()
      .unique()
      .references(() => organization.id, { onDelete: "cascade" }),
    wrappedKey: text().notNull(),
    masterKeyId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  () => [
    check(
      "data_key_owner",
      sql`num_nonnulls(repository_id, organization_id) = 1`,
    ),
  ],
);
