import { type Database, schema } from '@ghost/db';
import { and, desc, eq, exists, inArray, isNull, not } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** Each reviewer's latest verdict on a pull request, as a subquery. One whose `dismissalMessage` is set leaves that reviewer with none, rather than falling back to an older verdict. */
export function latestVerdicts(
  db: Database,
  pullRequestId: string | AnyPgColumn,
) {
  const review = schema.pullRequestReview;
  return db
    .selectDistinctOn([review.authorId], {
      authorId: review.authorId,
      state: review.state,
      dismissalMessage: review.dismissalMessage,
    })
    .from(review)
    .where(
      and(
        eq(review.pullRequestId, pullRequestId),
        inArray(review.state, ['approved', 'changes_requested']),
      ),
    )
    .orderBy(review.authorId, desc(review.createdAt))
    .as('latest');
}

export const REVIEW_FILTERS = [
  'none',
  'approved',
  'changes_requested',
] as const;
export type ReviewFilter = (typeof REVIEW_FILTERS)[number];

/** Whether the pull request in the outer query stands where `wanted` says: one standing change request outweighs any approval. */
export function reviewStandsAt(db: Database, wanted: ReviewFilter) {
  const standing = (state?: 'changes_requested') => {
    const latest = latestVerdicts(db, schema.pullRequest.id);
    return exists(
      db
        .select({ state: latest.state })
        .from(latest)
        .where(
          and(
            isNull(latest.dismissalMessage),
            state ? eq(latest.state, state) : undefined,
          ),
        ),
    );
  };
  if (wanted === 'none') return not(standing());
  const blocked = standing('changes_requested');
  return wanted === 'changes_requested'
    ? blocked
    : and(standing(), not(blocked));
}
