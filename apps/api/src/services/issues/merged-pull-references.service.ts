import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { errorMessage } from '../../lib/error-message.js';
import {
  resolveDefaultRef,
  toBranchRef,
} from '../../lib/git/tree/resolve-ref.js';
import { RepositoryMaterializerService } from '../git/materializer/repository-materializer.service.js';
import { IssueReferencesService } from './issue-references.service.js';

/** Closes what a pull request's description promises to, for a merge recorded without Ghost's own Merge button. */
@Injectable()
export class MergedPullReferencesService {
  private readonly logger = new Logger(MergedPullReferencesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly materializer: RepositoryMaterializerService,
    private readonly references: IssueReferencesService,
  ) {}

  /** Never rejects: the merge is already recorded. Only a merge into the default branch closes anything, the same rule GitHub follows. */
  async close({
    issueId,
    baseRepositoryId,
    baseRef,
    actorId,
  }: {
    /** The pull request's own issue. */
    issueId: string;
    baseRepositoryId: string;
    baseRef: string;
    actorId: string | null;
  }) {
    try {
      const [repository] = await this.db
        .select()
        .from(schema.repository)
        .where(eq(schema.repository.id, baseRepositoryId));
      if (!repository) return;
      const defaultRef = await resolveDefaultRef({
        gitDir: await this.materializer.open(repository),
      });
      if (defaultRef !== toBranchRef(baseRef)) return;
      await this.db.transaction((tx) =>
        this.references.closeReferenced(tx, {
          sources: [{ type: 'issue', id: issueId }],
          actorId,
          sourceIssueId: issueId,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `Issues named by merged pull request ${issueId} were not closed: ${errorMessage(error)}`,
      );
    }
  }
}
