import { schema } from '@ghost/db';
import {
  and,
  eq,
  ilike,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import type { GetRepositoriesQueryDTO } from '../../resources/repositories/dto/get-repositories.dto.js';
import { keyset } from '../db/keyset.js';
import { escapeLike, sameName } from '../db/sql.js';
import { repositoryQualifiers } from '../search/qualifiers.js';
import { ownerNameOf } from './access/repository-access.js';

const DEFAULT_PAGE_SIZE = 20;

const { repository, repositoryLanguageIndex, repositoryLanguageStat, stars } =
  schema;

const starCount = sql<number>`(select count(*)::int from ${stars} where ${stars.repositoryId} = ${repository.id})`;

/** The branch whose languages count. Only default branches are ever counted; without a chosen one the repository does not say which that is, so it is the last counted. */
const countedRef = sql`(select ${repositoryLanguageIndex.ref} from ${repositoryLanguageIndex} where ${repositoryLanguageIndex.repositoryId} = ${repository.id} and ${repositoryLanguageIndex.ref} = coalesce('refs/heads/' || ${repository.defaultBranch}, ${repositoryLanguageIndex.ref}) order by ${repositoryLanguageIndex.updatedAt} desc limit 1)`;

/** The language most of the default branch is written in, or null until it has been counted. */
export const mainLanguage = sql<
  string | null
>`(select ${repositoryLanguageStat.language} from ${repositoryLanguageStat} where ${repositoryLanguageStat.repositoryId} = ${repository.id} and ${repositoryLanguageStat.ref} = ${countedRef} order by ${repositoryLanguageStat.bytes} desc, ${repositoryLanguageStat.language} limit 1)`;

/** What every listing of repositories shows of one. The query joins its owner as `user` and `organization`. */
export const listedRepository = {
  id: repository.id,
  owner: ownerNameOf(schema.user, schema.organization),
  name: repository.name,
  slug: repository.slug,
  description: repository.description,
  visibility: repository.visibility,
  lastPushedAt: repository.lastPushedAt,
  createdAt: repository.createdAt,
  updatedAt: repository.updatedAt,
  starCount,
  language: mainLanguage.as('language'),
};

const SORTS = {
  updated: {
    direction: 'desc',
    keys: { lastPushedAt: repository.lastPushedAt, id: repository.id },
  },
  name: {
    direction: 'asc',
    keys: { slug: repository.slug, id: repository.id },
  },
  stars: { direction: 'desc', keys: { starCount, id: repository.id } },
} as const;

/** The order and page a listing was asked for. */
export function repositoryPage({
  sort = 'updated',
  direction = SORTS[sort].direction,
  cursor,
  limit = DEFAULT_PAGE_SIZE,
}: GetRepositoriesQueryDTO) {
  return keyset({ cursor, limit, direction, keys: SORTS[sort].keys });
}

/** The repositories a listing was narrowed to. An owner without a username has no page to link a repository under, so theirs are left out. */
export function repositoryFilter({
  q,
  type,
  visibility,
  language,
}: GetRepositoriesQueryDTO) {
  const { owner, name, rest } = repositoryQualifiers(q ?? '');
  const ownerName = ownerNameOf(schema.user, schema.organization);
  return and(
    isNotNull(ownerName),
    owner ? sameName(ownerName, owner) : undefined,
    name ? sameName(repository.slug, name) : undefined,
    matching(rest),
    type === 'source' ? isNull(repository.parentRepositoryId) : undefined,
    type === 'fork' ? isNotNull(repository.parentRepositoryId) : undefined,
    visibility ? eq(repository.visibility, visibility) : undefined,
    language ? sameName(mainLanguage, language) : undefined,
  );
}

function matching(text: string): SQL | undefined {
  if (!text) return undefined;

  const pattern = `%${escapeLike(text)}%`;
  return or(
    ilike(repository.name, pattern),
    ilike(repository.description, pattern),
  );
}
