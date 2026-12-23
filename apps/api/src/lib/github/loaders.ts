import { type Database, schema } from '@ghost/db';
import DataLoader from 'dataloader';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';

import type { GithubRequest } from '../../github/auth/github-request.js';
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
    /** Edits of an issue, comment or review per `<target type>:<target id>`, newest first. */
    contentEditsByTarget: new DataLoader<string, ContentEditRow[]>(
      async (keys) => {
        const targets = keys.map((key) => {
          const [targetType, ...id] = key.split(':');
          return {
            targetType: targetType as ContentEditRow['targetType'],
            targetId: id.join(':'),
          };
        });
        const rows = await db
          .select()
          .from(schema.contentEdit)
          .where(
            or(
              ...[...new Set(targets.map((target) => target.targetType))].map(
                (targetType) =>
                  and(
                    eq(schema.contentEdit.targetType, targetType),
                    inArray(
                      schema.contentEdit.targetId,
                      targets
                        .filter((target) => target.targetType === targetType)
                        .map((target) => target.targetId),
                    ),
                  ),
              ),
            ),
          )
          .orderBy(
            desc(schema.contentEdit.editedAt),
            desc(schema.contentEdit.id),
          );
        return targets.map(({ targetType, targetId }) =>
          rows.filter(
            (row) => row.targetType === targetType && row.targetId === targetId,
          ),
        );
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

export type ContentEditRow = typeof schema.contentEdit.$inferSelect;

export type ReviewRow = Awaited<ReturnType<typeof reviewsOf>>[number];

export type Loaders = ReturnType<typeof createLoaders>;
export type GraphqlContext = { req: GithubRequest; loaders: Loaders };
