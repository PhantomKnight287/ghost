import { schema } from '@ghost/db';
import { sql } from 'drizzle-orm';

/** Whether watching a repository emails the user, given `user` joined to their `repository_watch`. */
export const watchEmails = sql<boolean>`coalesce(${schema.repositoryWatch.email}, ${schema.user.emailWatching})`;

/** Whether following a thread emails the user, given `user` joined to their `issue_subscription` and `repository_watch`: the thread's own choice, then having taken part, then the watch. */
export const threadEmails = sql<boolean>`coalesce(${schema.issueSubscription.email}, nullif(${schema.issueSubscription.participating}, false), ${watchEmails})`;
