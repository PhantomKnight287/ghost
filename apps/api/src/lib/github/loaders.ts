import { type Database, schema } from '@ghost/db';
import DataLoader from 'dataloader';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { GithubRequest } from '../../github/auth/github-request.js';
import { editsBody, newestEditFirst } from '../edits/body-edits.js';
import { rulesetColumns } from '../rulesets/ruleset-columns.js';
import type { Ruleset } from '../rulesets/rulesets.types.js';
import { reviewsOf, usersByEmailOf } from './node-lookup.js';
import type { UserRow } from './nodes.js';

function byKey<Row>(rows: Row[], key: (row: Row) => string | null) {
  return new Map(
    rows.flatMap((row) => {
      const k = key(row);
      return k ? [[k, row] as const] : [];
    }),
  );
}

/** Per-request batch loaders; one set per GraphQL request so nothing is cached across viewers. */
export function createLoaders(db: Database) {
  return {
    usersById: new DataLoader<string, UserRow | null>(async (ids) => {
      const found = byKey(
        await db
          .select()
          .from(schema.user)
          .where(inArray(schema.user.id, [...ids])),
        (row) => row.id,
      );
      return ids.map((id) => found.get(id) ?? null);
    }),
    /** Logins match without regard to case, as on GitHub. */
    usersByLogin: new DataLoader<string, UserRow | null>(async (logins) => {
      const found = byKey(
        await db
          .select()
          .from(schema.user)
          .where(
            inArray(
              sql`lower(${schema.user.username})`,
              logins.map((login) => login.toLowerCase()),
            ),
          ),
        (row) => row.username?.toLowerCase() ?? null,
      );
      return logins.map((login) => found.get(login.toLowerCase()) ?? null);
    }),
    /** Keyed by lowercased email; see usersByEmailOf. */
    usersByEmail: new DataLoader<string, UserRow | null>(async (emails) => {
      const found = await usersByEmailOf(db, [...emails]);
      return emails.map((email) => found.get(email) ?? null);
    }),
    issueNumericIds: new DataLoader<string, number | null>(async (ids) => {
      const found = new Map(
        (
          await db
            .select({ id: schema.issue.id, numericId: schema.issue.numericId })
            .from(schema.issue)
            .where(inArray(schema.issue.id, [...ids]))
        ).map((row) => [row.id, row.numericId]),
      );
      return ids.map((id) => found.get(id) ?? null);
    }),
    /** Active rulesets per repository id, read once however many pull requests a query lists. */
    activeRulesetsByRepositoryId: new DataLoader<string, Ruleset[]>(
      async (ids) => {
        const rows = await db
          .select({
            ...rulesetColumns,
            repositoryId: schema.ruleset.repositoryId,
          })
          .from(schema.ruleset)
          .where(
            and(
              inArray(schema.ruleset.repositoryId, [...ids]),
              eq(schema.ruleset.enforcement, 'active'),
            ),
          )
          // Ref.rules pages through these by offset, so every read must list them alike; a ruleset's rules come sorted by type.
          .orderBy(asc(schema.ruleset.createdAt), asc(schema.ruleset.id));
        return ids.map((id) => rows.filter((row) => row.repositoryId === id));
      },
    ),
    /** Edits of the body of whatever has this id, newest first; ids are unique across every kind of target. */
    bodyEditsByTargetId: new DataLoader<string, ContentEditRow[]>(
      async (ids) => {
        const rows = await db
          .select()
          .from(schema.contentEdit)
          .where(and(inArray(schema.contentEdit.targetId, [...ids]), editsBody))
          .orderBy(...newestEditFirst);
        return ids.map((id) => rows.filter((row) => row.targetId === id));
      },
    ),
    /** Submitted reviews per pull_request id, oldest first; pending ones are their author's alone. */
    reviewsByPullRequestId: new DataLoader<string, ReviewRow[]>(async (ids) => {
      const rows = await reviewsOf(db, [...ids]);
      return ids.map((id) => rows.filter((row) => row.pullRequestId === id));
    }),
  };
}

/** The rows a loader finds for `keys`, leaving out keys it has no row for; a key whose load failed throws rather than reading as missing. */
export async function loadFound<Key, Row>(
  loader: DataLoader<Key, Row | null>,
  keys: readonly Key[],
) {
  const rows = await loader.loadMany(keys);
  const failure = rows.find((row) => row instanceof Error);
  if (failure) throw failure;
  return rows.filter((row): row is Row => row !== null);
}

type ContentEditRow = typeof schema.contentEdit.$inferSelect;

export type ReviewRow = Awaited<ReturnType<typeof reviewsOf>>[number];

export type Loaders = ReturnType<typeof createLoaders>;
export type GraphqlContext = { req: GithubRequest; loaders: Loaders };
