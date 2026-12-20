import { type Database, schema } from '@ghost/db';
import type { AppPermissions } from '@ghost/permissions';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type { AppInstallationCaller } from '../../github/auth/github-request.js';
import { withMetadata } from '../../lib/apps/permissions.js';
import { installationCovers } from '../../lib/repositories/access/repository-access.js';

@Injectable()
export class InstallationAccessService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Whether the caller's own installation covers the repository, and its token was not narrowed away from it. The bot's role may come from another installation of the same app; only this answers for the token in hand. */
  async covers(caller: AppInstallationCaller, repositoryId: string) {
    if (caller.repositoryIds && !caller.repositoryIds.includes(repositoryId))
      return false;
    const [row] = await this.db
      .select({ id: schema.repository.id })
      .from(schema.repository)
      .innerJoin(
        schema.appInstallation,
        eq(schema.appInstallation.id, caller.installationId),
      )
      .where(
        and(
          eq(schema.repository.id, repositoryId),
          installationCovers(schema.repository),
        ),
      );
    return row !== undefined;
  }

  /** The permissions accepted by the live installation of `appId` that covers the repository, or null when none does: what a `ghu_` token of that app may use there. A scoped token passes the one installation it is limited to. */
  async acceptedFor(
    appId: string,
    repositoryId: string,
    installationId: string | null = null,
  ): Promise<AppPermissions | null> {
    const [row] = await this.db
      .select({ permissions: schema.appInstallation.permissions })
      .from(schema.repository)
      .innerJoin(schema.appInstallation, installationCovers(schema.repository))
      .where(
        and(
          eq(schema.repository.id, repositoryId),
          eq(schema.appInstallation.appId, appId),
          isNull(schema.appInstallation.suspendedAt),
          installationId === null
            ? undefined
            : eq(schema.appInstallation.id, installationId),
        ),
      );
    return row?.permissions ?? null;
  }

  /** What the app asked for, with `metadata: read`: the most a `ghu_` token may use away from any repository. */
  async appPermissions(appId: string): Promise<AppPermissions> {
    const [row] = await this.db
      .select({ permissions: schema.app.permissions })
      .from(schema.app)
      .where(eq(schema.app.id, appId));
    return withMetadata(row?.permissions ?? {});
  }

  /** Whether the issue `number`, the issue comment with REST id `commentId`, or the issue event with REST id `eventId`, belongs to a pull request of the repository. */
  async onPullRequest(
    repositoryId: string,
    {
      number,
      commentId,
      eventId,
    }: { number?: number; commentId?: number; eventId?: number },
  ) {
    const [row] = await this.db
      .select({ isPullRequest: schema.issue.isPullRequest })
      .from(schema.issue)
      .leftJoin(
        schema.issueComment,
        eq(schema.issueComment.issueId, schema.issue.id),
      )
      .leftJoin(
        schema.issueEvent,
        eq(schema.issueEvent.issueId, schema.issue.id),
      )
      .where(
        and(
          eq(schema.issue.repositoryId, repositoryId),
          number !== undefined
            ? eq(schema.issue.number, number)
            : commentId !== undefined
              ? eq(schema.issueComment.numericId, commentId)
              : eq(schema.issueEvent.numericId, eventId!),
        ),
      )
      .limit(1);
    return row?.isPullRequest === true;
  }
}
