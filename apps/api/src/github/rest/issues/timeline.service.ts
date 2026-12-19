import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { inArray } from 'drizzle-orm';

import { DATABASE } from '../../../database/database.module.js';
import { encodeNodeId, type NodeType } from '../../../lib/github/node-id.js';
import { githubOrigins } from '../../../lib/github/origins.js';
import { pageOf, RestPage } from '../../../lib/github/rest.js';
import { timelineKind } from '../../../lib/github/timeline.js';
import { IssuesService } from '../../../resources/issues/issues.service.js';
import type {
  GithubRepositoryTarget,
  GithubViewer,
} from '../../auth/github-request.js';
import type { RepositoryNode } from '../../graphql/types/repository.type.js';
import { GithubReposService } from '../repos/repos.service.js';
import { GithubIssuesService } from './issues.service.js';

type TimelineItem = Awaited<
  ReturnType<IssuesService['getTimeline']>
>['timeline'][number];
type EventItem = Extract<TimelineItem, { kind: 'event' }>;
type PageQuery = { page?: unknown; per_page?: unknown };

/** GitHub's REST timeline and issue events over IssuesService's timeline, each item in the shape GitHub's REST reference gives its kind. */
@Injectable()
export class GithubTimelineService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly github: GithubIssuesService,
    private readonly issues: IssuesService,
    private readonly repos: GithubReposService,
    private readonly config: ConfigService,
  ) {}

  async timeline(
    target: GithubRepositoryTarget,
    number: number,
    query: PageQuery,
  ) {
    return this.page(target, number, query, () => true);
  }

  async events(
    target: GithubRepositoryTarget,
    number: number,
    query: PageQuery,
  ) {
    return this.page(target, number, query, (item) =>
      Boolean(timelineKind(item)?.isEvent),
    );
  }

  async event({ owner, repo, viewer }: GithubRepositoryTarget, id: number) {
    const repository = await this.github.readable(owner, repo, viewer);
    const { event, issueNumber } = await this.issues.getEvent({
      username: owner,
      repo,
      requesterId: viewer?.userId,
      numericId: id,
    });
    const [rest] = await this.items(repository, viewer, [event]);
    if (!rest) return null;
    return {
      ...rest,
      issue: await this.github.getIssue({ owner, repo, viewer }, issueNumber),
    };
  }

  async repositoryEvents(
    { owner, repo, viewer }: GithubRepositoryTarget,
    query: PageQuery,
  ) {
    const repository = await this.github.readable(owner, repo, viewer);
    const page = pageOf(query);
    const { events, issueNumbers } = await this.issues.listRepositoryEvents({
      username: owner,
      repo,
      requesterId: viewer?.userId,
      page: page.page,
      perPage: page.perPage + 1,
    });
    const shown = events.filter((item) => timelineKind(item)?.isEvent);
    const rests = await this.items(
      repository,
      viewer,
      shown.slice(0, page.perPage),
    );
    const issues = new Map(
      await Promise.all(
        [...new Set(issueNumbers.values())].map(
          async (number) =>
            [
              number,
              await this.github.getIssue({ owner, repo, viewer }, number),
            ] as const,
        ),
      ),
    );
    const items = rests.map((rest, index) => ({
      ...rest,
      issue: issues.get(issueNumbers.get(shown[index]!.event.issueId)!),
    }));
    // The repository-wide list is paged by the database; one item past the page says there is another.
    const total =
      page.offset + items.length + (events.length > page.perPage ? 1 : 0);
    return new RestPage(items, page, total);
  }

  private async page(
    { owner, repo, viewer }: GithubRepositoryTarget,
    number: number,
    query: PageQuery,
    keep: (item: TimelineItem) => boolean,
  ) {
    const repository = await this.github.readable(owner, repo, viewer);
    const { timeline } = await this.issues.getTimeline({
      username: owner,
      repo,
      number,
      requesterId: viewer?.userId,
    });
    // A commit that mentions the issue is GitHub's commit reference, which Ghost does not produce.
    const shown = timeline.filter(
      (item) =>
        timelineKind(item) !== null &&
        !(item.kind === 'reference' && item.sourceType === 'commit') &&
        keep(item),
    );
    const page = pageOf(query);
    const items = await this.items(
      repository,
      viewer,
      shown.slice(page.offset, page.offset + page.perPage),
      number,
    );
    return new RestPage(items, page, shown.length);
  }

  private async items(
    repository: RepositoryNode,
    viewer: GithubViewer | null,
    items: TimelineItem[],
    number?: number,
  ) {
    const origins = githubOrigins(this.config);
    const apiRepo = `${origins.api}/api/v3/repos/${repository.nameWithOwner}`;
    const { users } = await this.github.context(repository, {
      logins: items.flatMap((item) =>
        item.kind === 'event'
          ? [
              item.event.actorUsername,
              item.event.assigneeUsername ?? '',
              item.event.requestedReviewerUsername ?? '',
            ]
          : item.kind === 'reference'
            ? [item.actorUsername]
            : [],
      ),
      labels: [],
    });
    const user = (login: string | null | undefined) =>
      (login && users.get(login)) || null;
    const reviewIds = new Map(
      (items.some((item) => item.kind === 'review')
        ? await this.db
            .select({
              id: schema.pullRequestReview.id,
              numericId: schema.pullRequestReview.numericId,
            })
            .from(schema.pullRequestReview)
            .where(
              inArray(
                schema.pullRequestReview.id,
                items
                  .filter((item) => item.kind === 'review')
                  .map((item) => item.id),
              ),
            )
        : []
      ).map((row) => [row.id, row.numericId]),
    );
    const target = {
      owner: repository.ownerLogin,
      repo: repository.slug,
      viewer,
    };

    return Promise.all(
      items.map(async (item) => {
        if (item.kind === 'comment') {
          const row = await this.github.commentById(repository, item.id);
          const [comment] = await this.github.comments(repository, [row]);
          return { ...comment, event: 'commented', actor: comment!.user };
        }
        if (item.kind === 'review') {
          const numericId = reviewIds.get(item.id) ?? null;
          const author = user(item.authorUsername);
          return {
            id: numericId,
            node_id: encodeNodeId('PullRequestReview', item.id),
            user: author,
            actor: author,
            body: item.body ?? '',
            commit_id: item.commitSha,
            submitted_at: item.createdAt,
            state: (item.state ?? '').toLowerCase(),
            html_url: `${repository.url}/pull/${number}#pullrequestreview-${numericId}`,
            pull_request_url: `${apiRepo}/pulls/${number}`,
            author_association: 'NONE',
            event: 'reviewed',
          };
        }
        if (item.kind === 'reference') {
          const issue = await this.github
            .getIssue(
              {
                owner: item.repository.username,
                repo: item.repository.slug,
                viewer,
              },
              item.source?.number ?? 0,
            )
            .catch(() => null);
          return {
            actor: user(item.actorUsername),
            created_at: item.createdAt,
            updated_at: item.createdAt,
            source: { type: 'issue', issue },
            event: 'cross-referenced',
          };
        }
        return this.restEvent(item, repository, apiRepo, user, target);
      }),
    );
  }

  private async restEvent(
    item: EventItem,
    repository: RepositoryNode,
    apiRepo: string,
    user: (login: string | null | undefined) => unknown,
    target: GithubRepositoryTarget,
  ) {
    const kind = timelineKind(item)!;
    const { event } = item;
    if (event.type === 'committed') {
      const commit = await this.repos
        .commit(target, event.commitSha!)
        .catch(() => null);
      const sha = event.commitSha!;
      return {
        sha,
        node_id: encodeNodeId('Commit', `${repository.ghostId}:${sha}`),
        url: `${apiRepo}/git/commits/${sha}`,
        html_url: `${repository.url}/commit/${sha}`,
        // A commit the repository no longer holds still names its sha, message and author.
        author: commit?.commit.author ?? {
          name: event.commitAuthorName,
          email: null,
          date: null,
        },
        committer: commit?.commit.committer ?? null,
        message: commit?.commit.message ?? event.commitMessage ?? '',
        tree: null,
        parents: [],
        verification: commit?.commit.verification ?? null,
        event: kind.restEvent,
      };
    }
    // The closing commit, unless the request that closed it is one the reader cannot see.
    const commitId =
      event.type === 'closed'
        ? event.sourceIssueId
          ? null
          : event.commitSha
        : event.type === 'merged'
          ? event.commitSha
          : null;
    const generic = {
      id: item.numericId,
      node_id: encodeNodeId(kind.typename as NodeType, item.id),
      url: `${apiRepo}/issues/events/${item.numericId}`,
      actor: user(event.actorUsername),
      event: kind.restEvent,
      commit_id: commitId,
      commit_url: commitId ? `${apiRepo}/commits/${commitId}` : null,
      created_at: item.createdAt,
      performed_via_github_app: null,
    };
    switch (event.type) {
      case 'labeled':
      case 'unlabeled':
        return {
          ...generic,
          label: {
            name: event.labelName,
            color: await this.color(repository, event.labelName),
          },
        };
      case 'assigned':
      case 'unassigned':
        return {
          ...generic,
          assignee: user(event.assigneeUsername),
          assigner: user(event.actorUsername),
        };
      case 'renamed':
        return {
          ...generic,
          rename: { from: event.oldTitle, to: event.newTitle },
        };
      case 'review_requested':
      case 'review_request_removed':
        return {
          ...generic,
          review_requester: user(event.actorUsername),
          ...(event.requestedTeamSlug
            ? {
                requested_team: {
                  name: event.requestedTeamSlug,
                  slug: event.requestedTeamSlug,
                },
              }
            : { requested_reviewer: user(event.requestedReviewerUsername) }),
        };
      default:
        return generic;
    }
  }

  /** A label's color, or GitHub's default once the label is gone. */
  private async color(repository: RepositoryNode, name: string | null) {
    const { labels } = await this.issues.listLabels({
      username: repository.ownerLogin,
      repo: repository.slug,
    });
    return labels.find((label) => label.name === name)?.color ?? 'ededed';
  }
}
