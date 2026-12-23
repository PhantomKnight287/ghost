import { type Database, schema } from '@ghost/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { lastBodyEditOf } from '../edits/body-edits.js';
import { isoTimestamp } from '../db/sql.js';
import { visibleReview } from '../pull-requests/reviews.js';
import type { UserRow } from './nodes.js';
import type { GithubOrigins } from './origins.js';
import { type RestUser, toUserRest } from './rest.js';

/** The repository and number behind an issue's Ghost id, or null. */
export async function issueRefOf(db: Database, issueId: string) {
  const [row] = await db
    .select({
      repositoryId: schema.issue.repositoryId,
      number: schema.issue.number,
    })
    .from(schema.issue)
    .where(eq(schema.issue.id, issueId));
  return row ?? null;
}

/** The issues a pull request's body promises to close, in the order they were written; only these close on merge, so comments and other pull requests are left out. */
export async function closingIssueIdsOf(
  db: Database,
  pullRequestIssueId: string,
) {
  const rows = await db
    .select({ id: schema.issueReference.targetIssueId })
    .from(schema.issueReference)
    .innerJoin(
      schema.issue,
      eq(schema.issue.id, schema.issueReference.targetIssueId),
    )
    .where(
      and(
        eq(schema.issueReference.sourceType, 'issue'),
        eq(schema.issueReference.sourceId, pullRequestIssueId),
        eq(schema.issueReference.closing, true),
        eq(schema.issue.isPullRequest, false),
      ),
    )
    .orderBy(asc(schema.issueReference.createdAt));
  return rows.map((row) => row.id);
}

/** A comment with its author's username and the issue it belongs to, or null. */
export async function commentOf(db: Database, commentId: string) {
  const [row] = await db
    .select({
      issueId: schema.issueComment.issueId,
      id: schema.issueComment.id,
      body: schema.issueComment.body,
      createdAt: isoTimestamp(schema.issueComment.createdAt),
      updatedAt: isoTimestamp(schema.issueComment.updatedAt),
      authorUsername: sql<string>`coalesce(${schema.user.username}, '')`,
    })
    .from(schema.issueComment)
    .innerJoin(schema.user, eq(schema.user.id, schema.issueComment.authorId))
    .where(eq(schema.issueComment.id, commentId));
  return row ?? null;
}

/** Label names by id, for ids within one repository; ids from another repository are left out. */
export async function labelNamesOf(
  db: Database,
  repositoryId: string,
  labelIds: string[],
) {
  if (labelIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: schema.label.id, name: schema.label.name })
    .from(schema.label)
    .where(
      and(
        eq(schema.label.repositoryId, repositoryId),
        inArray(schema.label.id, labelIds),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Usernames by user id; unknown ids, and users without a username, are left out. */
export async function usernamesOf(db: Database, userIds: string[]) {
  if (userIds.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: schema.user.id, username: schema.user.username })
    .from(schema.user)
    .where(inArray(schema.user.id, userIds));
  return new Map(
    rows.flatMap((row) =>
      row.username ? [[row.id, row.username] as const] : [],
    ),
  );
}

/** The pull_request rows behind issue ids, keyed by issue id; issues that are not pull requests are left out. */
export async function pullRequestRowsOf(db: Database, issueIds: string[]) {
  if (issueIds.length === 0) return new Map<string, PullRequestRow>();
  const rows = await db
    .select({
      issueId: schema.pullRequest.issueId,
      id: schema.pullRequest.id,
      state: schema.pullRequest.state,
      draft: schema.pullRequest.draft,
      baseRepositoryId: schema.pullRequest.baseRepositoryId,
      baseRef: schema.pullRequest.baseRef,
      headRepositoryId: schema.pullRequest.headRepositoryId,
      headRef: schema.pullRequest.headRef,
      headSha: schema.pullRequest.headSha,
      mergeCommitSha: schema.pullRequest.mergeCommitSha,
      mergedAt: schema.pullRequest.mergedAt,
    })
    .from(schema.pullRequest)
    .where(inArray(schema.pullRequest.issueId, issueIds));
  return new Map(rows.map((row) => [row.issueId, row]));
}

export type PullRequestRow = Pick<
  typeof schema.pullRequest.$inferSelect,
  | 'issueId'
  | 'id'
  | 'state'
  | 'draft'
  | 'baseRepositoryId'
  | 'baseRef'
  | 'headRepositoryId'
  | 'headRef'
  | 'headSha'
  | 'mergeCommitSha'
  | 'mergedAt'
>;

/** The accounts behind commit emails, as GitHub's simple-user, keyed by lowercased email; an account without a username has no simple-user. */
export async function commitUsersOf(
  db: Database,
  emails: string[],
  origins: GithubOrigins,
) {
  const found = await usersByEmailOf(db, emails);
  return new Map<string, RestUser>(
    [...found].flatMap(([email, row]) =>
      row.username
        ? [
            [
              email,
              toUserRest(
                {
                  ghostId: row.id,
                  numericId: row.numericId,
                  login: row.username,
                  avatarUrl: row.image,
                },
                origins,
              ),
            ] as const,
          ]
        : [],
    ),
  );
}

/** The accounts behind commit author emails, keyed by the lowercased email. Only verified addresses count, as on GitHub, so nobody claims another's commits by adding their address. */
export async function usersByEmailOf(db: Database, emails: string[]) {
  const wanted = [...new Set(emails.map((email) => email.toLowerCase()))];
  if (wanted.length === 0) return new Map<string, UserRow>();
  const [primaries, extras] = await Promise.all([
    db
      .select()
      .from(schema.user)
      .where(
        and(
          inArray(sql`lower(${schema.user.email})`, wanted),
          eq(schema.user.emailVerified, true),
        ),
      ),
    db
      .select({ email: schema.userEmail.email, user: schema.user })
      .from(schema.userEmail)
      .innerJoin(schema.user, eq(schema.user.id, schema.userEmail.userId))
      .where(
        and(
          inArray(sql`lower(${schema.userEmail.email})`, wanted),
          eq(schema.userEmail.verified, true),
        ),
      ),
  ]);
  return new Map<string, UserRow>([
    ...extras.map((row) => [row.email.toLowerCase(), row.user] as const),
    ...primaries.map((row) => [row.email.toLowerCase(), row] as const),
  ]);
}

/** Submitted reviews of pull_request ids, oldest first, then `viewerId`'s pending one: a pending review is its author's alone. */
export function reviewsOf(
  db: Database,
  pullRequestIds: string[],
  viewerId?: string,
) {
  return db
    .select({
      id: schema.pullRequestReview.id,
      numericId: schema.pullRequestReview.numericId,
      pullRequestId: schema.pullRequestReview.pullRequestId,
      authorLogin: sql<string>`coalesce(${schema.user.username}, '')`,
      state: schema.pullRequestReview.state,
      body: schema.pullRequestReview.body,
      commitSha: schema.pullRequestReview.commitSha,
      dismissed: sql<boolean>`${schema.pullRequestReview.dismissalMessage} is not null`,
      createdAt: schema.pullRequestReview.createdAt,
      submittedAt: schema.pullRequestReview.submittedAt,
      lastEdit: lastBodyEditOf('review', schema.pullRequestReview.id),
    })
    .from(schema.pullRequestReview)
    .innerJoin(
      schema.user,
      eq(schema.user.id, schema.pullRequestReview.authorId),
    )
    .where(
      and(
        inArray(schema.pullRequestReview.pullRequestId, pullRequestIds),
        visibleReview(viewerId),
      ),
    )
    .orderBy(
      asc(schema.pullRequestReview.submittedAt),
      asc(schema.pullRequestReview.id),
    );
}

/** The integer ids GitHub's release shapes need, which ReleasesService leaves out, keyed by Ghost id. */
export async function releaseNumericIdsOf(db: Database, releaseIds: string[]) {
  const rows =
    releaseIds.length > 0
      ? await db
          .select({
            id: schema.release.id,
            numericId: schema.release.numericId,
          })
          .from(schema.release)
          .where(inArray(schema.release.id, releaseIds))
      : [];
  return new Map(rows.map((row) => [row.id, row.numericId]));
}

/** The integer ids GitHub's status shape needs, which CommitStatusesService leaves out, keyed by Ghost id. */
export async function commitStatusNumericIdsOf(
  db: Database,
  statusIds: string[],
) {
  const rows =
    statusIds.length > 0
      ? await db
          .select({
            id: schema.commitStatus.id,
            numericId: schema.commitStatus.numericId,
          })
          .from(schema.commitStatus)
          .where(inArray(schema.commitStatus.id, statusIds))
      : [];
  return new Map(rows.map((row) => [row.id, row.numericId]));
}

/** What GitHub's release asset has and ReleasesService's asset leaves out, keyed by Ghost id. */
export async function releaseAssetExtrasOf(db: Database, assetIds: string[]) {
  const rows =
    assetIds.length > 0
      ? await db
          .select({
            id: schema.releaseAsset.id,
            numericId: schema.releaseAsset.numericId,
            label: schema.releaseAsset.label,
            updatedAt: isoTimestamp(schema.releaseAsset.updatedAt),
            uploaderLogin: schema.user.username,
          })
          .from(schema.releaseAsset)
          .leftJoin(
            schema.user,
            eq(schema.user.id, schema.releaseAsset.uploaderId),
          )
          .where(inArray(schema.releaseAsset.id, assetIds))
      : [];
  return new Map(rows.map(({ id, ...extras }) => [id, extras]));
}

export type ReleaseAssetExtras =
  Awaited<ReturnType<typeof releaseAssetExtrasOf>> extends Map<string, infer T>
    ? T
    : never;

/** The integer ids the REST layer shows for check runs, with their suite's. */
export async function checkRunNumericIdsOf(db: Database, runIds: string[]) {
  const rows =
    runIds.length > 0
      ? await db
          .select({
            id: schema.checkRun.id,
            numericId: schema.checkRun.numericId,
            suiteNumericId: schema.checkSuite.numericId,
          })
          .from(schema.checkRun)
          .innerJoin(
            schema.checkSuite,
            eq(schema.checkSuite.id, schema.checkRun.suiteId),
          )
          .where(inArray(schema.checkRun.id, runIds))
      : [];
  return new Map(rows.map(({ id, ...ids }) => [id, ids]));
}

export async function checkSuiteNumericIdsOf(db: Database, suiteIds: string[]) {
  const rows =
    suiteIds.length > 0
      ? await db
          .select({
            id: schema.checkSuite.id,
            numericId: schema.checkSuite.numericId,
          })
          .from(schema.checkSuite)
          .where(inArray(schema.checkSuite.id, suiteIds))
      : [];
  return new Map(rows.map((row) => [row.id, row.numericId]));
}

/** The Ghost id behind a REST check run or suite id, or a sentinel that matches nothing, so the service answers its own 404. */
export async function checkIdOf(
  db: Database,
  kind: 'run' | 'suite',
  numericId: string,
) {
  const table = kind === 'run' ? schema.checkRun : schema.checkSuite;
  const parsed = Number(numericId);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return '';
  const [row] = await db
    .select({ id: table.id })
    .from(table)
    .where(eq(table.numericId, parsed));
  return row?.id ?? '';
}
