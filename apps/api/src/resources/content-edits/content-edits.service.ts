import { type Database, schema } from '@ghost/db';
import { atLeast } from '@ghost/permissions';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import type { Executor } from '../../lib/db/executor.js';
import {
  bodyEditColumns,
  bodyVersions,
  editsBody,
  newestEditFirst,
} from '../../lib/edits/body-edits.js';
import {
  ContentEditNotFoundError,
  NotRevisionAuthorError,
} from '../../lib/edits/edits.errors.js';
import { RepositoryAccessService } from '../../services/git/repository-access/repository-access.service.js';
import type { HistoryTarget } from './dto/content-edit.dto.js';

type RepositoryRef = { username: string; repo: string };

const TARGETS = {
  issue: schema.issue,
  issue_comment: schema.issueComment,
  review: schema.pullRequestReview,
  review_comment: schema.pullRequestReviewComment,
} as const satisfies Record<HistoryTarget, unknown>;

/** The versions an issue, pull request, comment or review has been through. Whoever can read the repository reads them; deleting one takes having written it, or admin. */
@Injectable()
export class ContentEditsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly access: RepositoryAccessService,
  ) {}

  async list({
    targetType,
    targetId,
    requesterId,
    ...ref
  }: RepositoryRef & {
    requesterId?: string;
    targetType: HistoryTarget;
    targetId: string;
  }) {
    const repository = await this.access.authorize({
      ...ref,
      requesterId,
      operation: 'read',
    });
    const versions = await this.versions(this.db, repository.id, {
      targetType,
      targetId,
    });
    const userIds = versions
      .flatMap((version) => [version.editorId, version.deletedById])
      .filter((id) => id !== null);
    const users = new Map(
      userIds.length === 0
        ? []
        : (
            await this.db
              .select({
                id: schema.user.id,
                username: schema.user.username,
                name: schema.user.name,
              })
              .from(schema.user)
              .where(inArray(schema.user.id, userIds))
          ).map((user) => [user.id, user]),
    );
    const isAdmin = atLeast(repository.viewerRole, 'admin');
    return {
      revisions: versions.map((version) => ({
        id: version.revisionId,
        body: version.body,
        editorUsername: users.get(version.editorId ?? '')?.username ?? null,
        editorName: users.get(version.editorId ?? '')?.name ?? null,
        editedAt: version.editedAt.toISOString(),
        deletedAt: version.deletedAt?.toISOString() ?? null,
        deletedByUsername:
          users.get(version.deletedById ?? '')?.username ?? null,
        deletedByName: users.get(version.deletedById ?? '')?.name ?? null,
        viewerCanDelete:
          version.revisionId !== null &&
          version.deletedAt === null &&
          requesterId !== undefined &&
          (isAdmin || version.editorId === requesterId),
      })),
    };
  }

  /** Removes a version's text for good, such as a pasted secret, and leaves its place in the history. Everything else that edit replaced goes with it. */
  async delete({
    revisionId,
    requesterId,
    ...ref
  }: RepositoryRef & { requesterId: string; revisionId: string }) {
    const repository = await this.access.authorize({
      ...ref,
      requesterId,
      operation: 'read',
    });
    await this.db.transaction(async (tx) => {
      const [edit] = await tx
        .select()
        .from(schema.contentEdit)
        .where(
          and(
            eq(schema.contentEdit.id, revisionId),
            eq(schema.contentEdit.repositoryId, repository.id),
            inArray(
              schema.contentEdit.targetType,
              Object.keys(TARGETS) as HistoryTarget[],
            ),
            editsBody,
          ),
        )
        .for('update');
      if (!edit) throw new ContentEditNotFoundError();
      const version = (
        await this.versions(tx, repository.id, {
          targetType: edit.targetType as HistoryTarget,
          targetId: edit.targetId,
        })
      ).find((candidate) => candidate.revisionId === edit.id);
      if (
        !atLeast(repository.viewerRole, 'admin') &&
        version?.editorId !== requesterId
      )
        throw new NotRevisionAuthorError();
      if (edit.deletedAt) return;
      await tx
        .update(schema.contentEdit)
        .set({
          changes: Object.fromEntries(
            Object.keys(edit.changes).map((field) => [field, null]),
          ),
          deletedAt: new Date(),
          deletedById: requesterId,
        })
        .where(eq(schema.contentEdit.id, edit.id));
    });
    return { deleted: true };
  }

  private async versions(
    db: Executor,
    repositoryId: string,
    { targetType, targetId }: { targetType: HistoryTarget; targetId: string },
  ) {
    const edits = await db
      .select(bodyEditColumns)
      .from(schema.contentEdit)
      .where(
        and(
          eq(schema.contentEdit.repositoryId, repositoryId),
          eq(schema.contentEdit.targetType, targetType),
          eq(schema.contentEdit.targetId, targetId),
          editsBody,
        ),
      )
      .orderBy(...newestEditFirst);
    if (edits.length === 0) return [];
    const target = TARGETS[targetType];
    const [original] = await db
      .select({ authorId: target.authorId, createdAt: target.createdAt })
      .from(target)
      .where(eq(target.id, targetId));
    return original ? bodyVersions(edits, original) : [];
  }
}
