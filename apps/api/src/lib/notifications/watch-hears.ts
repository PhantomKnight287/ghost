import { schema } from '@ghost/db';
import { sql } from 'drizzle-orm';

type Thread = { id: string; isPullRequest: boolean };

/** Whether the `repository_watch` row in scope covers a thread: at `all`, or at `custom` for its kind and, if narrowed to labels, one it carries. */
export function watchHears(thread: Thread) {
  const { userId, repositoryId, level } = schema.repositoryWatch;
  return sql<boolean>`(${level} = 'all' or (${customFor(thread)} and (not exists (select 1 from ${schema.repositoryWatchLabel} f where f.user_id = ${userId} and f.repository_id = ${repositoryId}) or ${firstMatch(thread)} is not null)))`;
}

/** Whether the row is narrowed to a label just added to the thread. Several added at once, `addedIds`, are an event each; only the first that matches counts, or each would send an email. */
export function watchAwaits(
  thread: Thread,
  labelId: string,
  addedIds: string[],
) {
  return sql<boolean>`(${customFor(thread)} and coalesce(${firstMatch(thread, sql` and f.label_id = any(${sql.param(addedIds)}::text[])`)} = ${labelId}, false))`;
}

function customFor({ isPullRequest }: Thread) {
  return sql`${schema.repositoryWatch.level} = 'custom' and ${isPullRequest ? 'pull_requests' : 'issues'} = any(${schema.repositoryWatch.activities})`;
}

function firstMatch({ id }: Thread, among = sql``) {
  return sql`(select min(f.label_id) from ${schema.repositoryWatchLabel} f join ${schema.issueLabel} l on l.label_id = f.label_id and l.issue_id = ${id} where f.user_id = ${schema.repositoryWatch.userId} and f.repository_id = ${schema.repositoryWatch.repositoryId}${among})`;
}
