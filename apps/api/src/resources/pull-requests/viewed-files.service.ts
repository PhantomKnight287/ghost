import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';

@Injectable()
export class ViewedFilesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async marks(pullRequestId: string, userId: string) {
    const rows = await this.db
      .select({
        path: schema.pullRequestViewedFile.path,
        blobs: schema.pullRequestViewedFile.blobs,
      })
      .from(schema.pullRequestViewedFile)
      .where(
        and(
          eq(schema.pullRequestViewedFile.pullRequestId, pullRequestId),
          eq(schema.pullRequestViewedFile.userId, userId),
        ),
      );
    return new Map(rows.map((row) => [row.path, row.blobs]));
  }

  async mark(params: {
    pullRequestId: string;
    userId: string;
    path: string;
    blobs: string;
  }) {
    await this.db
      .insert(schema.pullRequestViewedFile)
      .values(params)
      .onConflictDoUpdate({
        target: [
          schema.pullRequestViewedFile.pullRequestId,
          schema.pullRequestViewedFile.userId,
          schema.pullRequestViewedFile.pathKey,
        ],
        set: { blobs: params.blobs, viewedAt: new Date() },
        // two paths sharing a digest must not overwrite each other's mark
        setWhere: eq(schema.pullRequestViewedFile.path, params.path),
      });
  }

  async unmark(params: {
    pullRequestId: string;
    userId: string;
    path: string;
  }) {
    await this.db
      .delete(schema.pullRequestViewedFile)
      .where(
        and(
          eq(schema.pullRequestViewedFile.pullRequestId, params.pullRequestId),
          eq(schema.pullRequestViewedFile.userId, params.userId),
          eq(schema.pullRequestViewedFile.path, params.path),
        ),
      );
  }
}
