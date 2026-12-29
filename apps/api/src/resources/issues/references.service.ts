import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { sameName } from '../../lib/db/sql.js';
import {
  ownerNameOf,
  readableRepositoryIds,
  repositoryFullNameOf,
} from '../../lib/repositories/access/repository-access.js';

// `issue.number` is a Postgres `integer`; a bigger number would fail the query.
const MAX_ISSUE_NUMBER = 2_147_483_647;

/** Looks up the issues and pull requests a text mentions, wherever they live. */
@Injectable()
export class ReferencesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** The title and state of each of `references`, as `owner/repo#number`. One the requester cannot read is left out just as one that does not exist, so the answer never tells the two apart. */
  async threads({
    references,
    requesterId,
  }: {
    references: string[];
    requesterId?: string;
  }) {
    const asked = [...new Set(references)].flatMap((reference) => {
      const [repository, number] = reference.toLowerCase().split('#');
      return Number(number) <= MAX_ISSUE_NUMBER
        ? [{ reference, repository, number: Number(number) }]
        : [];
    });
    const repositories = await this.repositoriesNamed([
      ...new Set(asked.map(({ repository }) => repository)),
    ]);
    const found = asked.flatMap(({ repository, ...rest }) => {
      const repositoryId = repositories.get(repository);
      return repositoryId ? [{ ...rest, repositoryId }] : [];
    });
    if (found.length === 0) return { threads: [] };

    const rows = await this.db
      .select({
        repositoryId: schema.issue.repositoryId,
        number: schema.issue.number,
        title: schema.issue.title,
        state: sql<
          (typeof schema.pullRequestState.enumValues)[number]
        >`coalesce(${schema.pullRequest.state}::text, ${schema.issue.state}::text)`,
        isDraft: sql<boolean>`coalesce(${schema.pullRequest.draft}, false)`,
        isPullRequest: schema.issue.isPullRequest,
      })
      .from(schema.issue)
      .leftJoin(
        schema.pullRequest,
        eq(schema.pullRequest.issueId, schema.issue.id),
      )
      .where(
        and(
          inArray(
            schema.issue.repositoryId,
            readableRepositoryIds(
              this.db,
              requesterId ? { userId: requesterId } : null,
              inArray(schema.repository.id, [
                ...new Set(found.map(({ repositoryId }) => repositoryId)),
              ]),
            ),
          ),
          or(
            ...found.map(({ repositoryId, number }) =>
              and(
                eq(schema.issue.repositoryId, repositoryId),
                eq(schema.issue.number, number),
              ),
            ),
          ),
        ),
      );
    return {
      threads: found.flatMap(({ reference, repositoryId, number }) => {
        const row = rows.find(
          (each) =>
            each.repositoryId === repositoryId && each.number === number,
        );
        if (!row) return [];
        const { title, state, isDraft, isPullRequest } = row;
        return [{ reference, title, state, isDraft, isPullRequest }];
      }),
    };
  }

  /** The id behind each lowercase `owner/repo`. A renamed or transferred repository is still found by its old name, as long as nothing took that name since. */
  private async repositoriesNamed(names: string[]) {
    const matching = (
      owner: SQL | typeof schema.repositoryRedirect.ownerName,
      slug:
        | typeof schema.repository.slug
        | typeof schema.repositoryRedirect.slug,
      wanted: string[],
    ) =>
      or(
        ...wanted.map((name) => {
          const [ownerName, repo] = name.split('/');
          return and(sameName(owner, ownerName), sameName(slug, repo));
        }),
      );
    const byName = new Map<string, string>();
    if (names.length === 0) return byName;
    const current = await this.db
      .select({
        id: schema.repository.id,
        name: sql<string>`lower(${repositoryFullNameOf(schema.user, schema.organization, schema.repository)})`,
      })
      .from(schema.repository)
      .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
      .leftJoin(
        schema.organization,
        eq(schema.organization.id, schema.repository.organizationId),
      )
      .where(
        matching(
          ownerNameOf(schema.user, schema.organization),
          schema.repository.slug,
          names,
        ),
      );
    for (const { id, name } of current) byName.set(name, id);

    const missing = names.filter((name) => !byName.has(name));
    if (missing.length === 0) return byName;
    const redirects = await this.db
      .select({
        id: schema.repositoryRedirect.repositoryId,
        name: sql<string>`lower(${schema.repositoryRedirect.ownerName} || '/' || ${schema.repositoryRedirect.slug})`,
      })
      .from(schema.repositoryRedirect)
      .where(
        matching(
          schema.repositoryRedirect.ownerName,
          schema.repositoryRedirect.slug,
          missing,
        ),
      );
    for (const { id, name } of redirects) byName.set(name, id);
    return byName;
  }
}
