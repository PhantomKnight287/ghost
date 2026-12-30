import { schema } from '@ghost/db';
import { and, eq } from 'drizzle-orm';

import type { Executor } from '../db/executor.js';
import { publishEvent } from '../events/events.js';

/** Watches a repository for someone whose settings ask for it when they create one, or join one. Leaves a choice they already made alone. */
export async function autoWatch(
  db: Executor,
  {
    userId,
    repositoryId,
    on,
  }: { userId: string; repositoryId: string; on: 'created' | 'joined' },
) {
  const [settings] = await db
    .select({ userId: schema.notificationSettings.userId })
    .from(schema.notificationSettings)
    .where(
      and(
        eq(schema.notificationSettings.userId, userId),
        on === 'created'
          ? schema.notificationSettings.autoWatchCreated
          : schema.notificationSettings.autoWatchJoined,
      ),
    );
  if (!settings) return;
  const watched = await db
    .insert(schema.repositoryWatch)
    .values({ userId, repositoryId, level: 'all' })
    .onConflictDoNothing()
    .returning({ level: schema.repositoryWatch.level });
  if (watched.length === 0) return;
  await publishEvent(db, {
    type: 'watch.started',
    repositoryId,
    actorId: userId,
    payload: {},
  });
}
