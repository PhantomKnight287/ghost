import { schema } from '@ghost/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { Transaction } from '../db/executor.js';
import { publishEvent } from '../events/events.js';
import { acceptedCollaboration } from '../repositories/access/repository-access.js';

/** Watches a repository for someone whose settings ask for it when they create one, or accept an invitation to one. */
export async function autoWatch(
  db: Transaction,
  {
    userId,
    repositoryId,
    on,
  }: { userId: string; repositoryId: string; on: 'created' | 'joined' },
) {
  const wanted = await db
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
  await watchAll(
    db,
    wanted.map((settings) => ({ ...settings, repositoryId })),
  );
}

/** The same for what teams give their members: every repository of the teams `userId` joined, or `repositoryId` for every member once a team is given it. Whoever already had it as a collaborator or through another team did not join it now, and may have stopped watching it. */
export async function autoWatchThroughTeams(
  db: Transaction,
  {
    teamIds,
    ...joined
  }: { teamIds: string[] } & ({ userId: string } | { repositoryId: string }),
) {
  const wanted = await db
    .select({
      userId: schema.teamMember.userId,
      repositoryId: schema.repositoryTeam.repositoryId,
    })
    .from(schema.teamMember)
    .innerJoin(
      schema.repositoryTeam,
      eq(schema.repositoryTeam.teamId, schema.teamMember.teamId),
    )
    .innerJoin(
      schema.notificationSettings,
      and(
        eq(schema.notificationSettings.userId, schema.teamMember.userId),
        schema.notificationSettings.autoWatchJoined,
      ),
    )
    .leftJoin(
      schema.repositoryCollaborator,
      acceptedCollaboration(schema.repositoryTeam.repositoryId, {
        userId: schema.teamMember.userId,
      }),
    )
    .where(
      and(
        inArray(schema.teamMember.teamId, teamIds),
        'userId' in joined
          ? eq(schema.teamMember.userId, joined.userId)
          : eq(schema.repositoryTeam.repositoryId, joined.repositoryId),
        isNull(schema.repositoryCollaborator.id),
        sql`not exists (select 1 from ${schema.teamMember} other join ${schema.repositoryTeam} given on given.team_id = other.team_id where other.user_id = ${schema.teamMember.userId} and given.repository_id = ${schema.repositoryTeam.repositoryId} and other.team_id <> all(${sql.param(teamIds)}::text[]))`,
      ),
    );
  await watchAll(db, wanted);
}

/** Leaves a choice someone already made alone. Its own transaction, or a savepoint in the caller's, so no watch starts without its event. */
async function watchAll(
  db: Transaction,
  watches: { userId: string; repositoryId: string }[],
) {
  if (watches.length === 0) return;
  await db.transaction(async (tx) => {
    const started = await tx
      .insert(schema.repositoryWatch)
      .values(watches.map((watch) => ({ ...watch, level: 'all' as const })))
      .onConflictDoNothing()
      .returning({
        userId: schema.repositoryWatch.userId,
        repositoryId: schema.repositoryWatch.repositoryId,
      });
    for (const { userId, repositoryId } of started) {
      await publishEvent(tx, {
        type: 'watch.started',
        repositoryId,
        actorId: userId,
        payload: {},
      });
    }
  });
}
