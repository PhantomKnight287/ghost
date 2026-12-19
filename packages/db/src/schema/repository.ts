import { createId } from "@paralleldrive/cuid2";
import { isNotNull, isNull, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  date,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { organization, user } from "./auth.js";

export const repositoryVisiblity = pgEnum("repository_visibility", [
  "public",
  "private",
]);

export const repository = pgTable(
  "repository",
  {
    id: text()
      .primaryKey()
      .unique()
      .notNull()
      .$defaultFn(() => `repo_${createId()}`),
    // Integer id for the GitHub compatibility layer only (REST `id`, GraphQL `databaseId`); nothing references it and Ghost's own API does not expose it.
    numericId: bigint({ mode: "number" })
      .generatedAlwaysAsIdentity()
      .notNull()
      .unique(),
    name: text().notNull(),
    slug: text().notNull(),
    description: text(),
    organizationId: text().references(() => organization.id, {
      onDelete: "cascade",
    }),
    // Deleting the owner's account deletes the repository with it; transfer it first to keep it.
    ownerId: text()
      .references(() => user.id, { onDelete: "cascade" })
      .notNull(),

    visibility: repositoryVisiblity().notNull().default("private"),
    // Branch name without `refs/heads/`. Null lets the materializer pick main, master or the first branch.
    defaultBranch: text(),
    lastPushedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    // issues, pull requests and stacks take their numbers from it, as on GitHub
    lastIssueNumber: integer().notNull().default(0),
    // An API from before migration 0094 numbers stacks from it, so a stack created now moves it too and an old instance still serving during a deploy cannot repeat a number; a later migration drops it.
    lastStackNumber: integer().notNull().default(0),
    // AnyPgColumn breaks the circular inference a self-reference would otherwise cause
    parentRepositoryId: text().references((): AnyPgColumn => repository.id, {
      onDelete: "set null",
    }),

    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    // Slugs match ignoring case, so two may not differ only in case.
    uniqueIndex("repository_org_slug_idx")
      .on(t.organizationId, sql`lower(${t.slug})`)
      .where(isNotNull(t.organizationId)),

    uniqueIndex("repository_owner_slug_idx")
      .on(t.ownerId, sql`lower(${t.slug})`)
      .where(isNull(t.organizationId)),
  ],
);

/** Which commit last touched each path of a ref, so a directory listing is one indexed query instead of a `git log` per entry. Every ancestor directory has a row; deleted paths keep theirs and are hidden by the join against `ls-tree`. */
export const repositoryPathCommit = pgTable(
  "repository_path_commit",
  {
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    ref: text().notNull(),
    // "" is the repository root, so its row is the tip commit of the ref
    path: text().notNull(),
    commitSha: text().notNull(),
    committedAt: timestamp({ withTimezone: true }).notNull(),
    subject: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.ref, t.path] })],
);

/** How far `repository_path_commit` has been walked for a ref. A stored sha still reachable from the tip means the next walk covers only new commits; anything else forces a rebuild. */
export const repositoryRefIndex = pgTable(
  "repository_ref_index",
  {
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    ref: text().notNull(),
    indexedCommitSha: text().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.ref] })],
);

export const repositoryLanguageStat = pgTable(
  "repository_language_stat",
  {
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    ref: text().notNull(),
    language: text().notNull(),
    bytes: bigint({ mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.ref, t.language] })],
);

/** How far the language stats have been computed for a ref. A stored sha that is still an ancestor of the tip lets the next sync apply only the changed blobs; anything else forces a full `ls-tree` recount. */
export const repositoryLanguageIndex = pgTable(
  "repository_language_index",
  {
    repositoryId: text()
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    ref: text().notNull(),
    indexedCommitSha: text().notNull(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.ref] })],
);

/** Daily commit counts per lowercased author email on a repository's default branch, so the profile contribution graph is one indexed query. `authorId` is resolved at sync time and readers match on both, so adding an email never needs a reindex. */
export const repositoryContribution = pgTable(
  "repository_contribution",
  {
    repositoryId: text("repository_id")
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    authorEmail: text("author_email").notNull(),
    // UTC calendar day, YYYY-MM-DD.
    day: date("day").notNull(),
    // Name from the author's newest indexed commit.
    authorName: text("author_name").notNull(),
    // Linked account, if the author email matches one. Null for not-yet-registered authors; backfilled once they register.
    authorId: text("author_id").references(() => user.id, {
      onDelete: "set null",
    }),
    commits: integer("commits").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.authorEmail, t.day] })],
);

/** How far `repository_contribution` has been walked. One cursor per repository, since only the default branch is indexed; an unreachable sha forces a rebuild. */
export const repositoryContributionIndex = pgTable(
  "repository_contribution_index",
  {
    repositoryId: text("repository_id")
      .references(() => repository.id, { onDelete: "cascade" })
      .notNull(),
    indexedCommitSha: text("indexed_commit_sha").notNull(),
    /** Non-merge commits up to `indexedCommitSha`. Kept here because summing the per-author rows counts a co-authored commit once per author. */
    commitCount: integer("commit_count").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [primaryKey({ columns: [t.repositoryId] })],
);
