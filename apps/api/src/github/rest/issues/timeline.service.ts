import { DomainError } from '../../../domain/errors.js';
import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { inArray } from 'drizzle-orm';

import { DATABASE } from '../../../database/database.module.js';
import { encodeNodeId, type NodeType } from '../../../lib/github/node-id.js';
import { githubOrigins } from '../../../lib/github/origins.js';
import { pageOf, RestPage } from '../../../lib/github/rest.js';
import {
  GITHUB_EVENT_TYPES,
  timelineKind,
} from '../../../lib/github/timeline.js';
import { IssueEventNotFoundError } from '../../../lib/issues/issues.errors.js';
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
    // An event GitHub has no kind for, or one its timeline shows as something else, is not one of its issue events.
    if (!timelineKind(event)?.isEvent) throw new IssueEventNotFoundError();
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
    const { events, total, issueNumbers } =
      await this.issues.listRepositoryEvents({
        username: owner,
        repo,
        requesterId: viewer?.userId,
        page: page.page,
        perPage: page.perPage,
        types: GITHUB_EVENT_TYPES as never,
      });
    const shown = events;
    const rests = await this.items(repository, viewer, shown);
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
    const candidates = timeline.filter(
      (item) =>
        timelineKind(item) !== null &&
        !(item.kind === 'reference' && item.sourceType === 'commit') &&
        keep(item),
    );
    // The token's own limits apply to a reference's source, so drop the ones it cannot read before the page and its total are cut.
    const readable = await Promise.all(
      candidates.map(async (item) => {
        if (item.kind !== 'reference') return true;
        if (!item.source) return false;
        const source = await this.github
          .getIssue(
            {
              owner: item.repository.username,
              repo: item.repository.slug,
              viewer,
            },
            item.source.number,
          )
          .catch((error) => {
            // Not found, forbidden or out of the token's scope: the viewer cannot see it.
            if (error instanceof DomainError) return null;
            throw error;
          });
        return source !== null;
      }),
    );
    const shown = candidates.filter((_, index) => readable[index]);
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
            : item.kind === 'review'
              ? [item.authorUsername ?? '']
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
    // The repository's labels, read once for the page and only if a label event is on it.
    let read: Promise<{ name: string; color: string }[]> | undefined;
    const labels = () =>
      (read ??= this.issues
        .listLabels({
          username: repository.ownerLogin,
          repo: repository.slug,
          requesterId: viewer?.userId,
        })
        .then((result) => result.labels));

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
          const issue = await this.github.getIssue(
            {
              owner: item.repository.username,
              repo: item.repository.slug,
              viewer,
            },
            item.source?.number ?? 0,
          );
          return {
            actor: user(item.actorUsername),
            created_at: item.createdAt,
            updated_at: item.createdAt,
            source: { type: 'issue', issue },
            event: 'cross-referenced',
          };
        }
        return this.restEvent(item, repository, apiRepo, user, target, labels);
      }),
    );
  }

  private async restEvent(
    item: EventItem,
    repository: RepositoryNode,
    apiRepo: string,
    user: (login: string | null | undefined) => unknown,
    target: GithubRepositoryTarget,
    labels: () => Promise<{ name: string; color: string }[]>,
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
    // A closing commit pushed to another repository, maybe a private one, is not named; only one this repository holds is.
    const commitId =
      event.type === 'closed'
        ? event.sourceIssueId || !event.commitSha
          ? null
          : await this.repos.commit(target, event.commitSha).then(
              () => event.commitSha,
              () => null,
            )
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
            color:
              (await labels()).find((label) => label.name === event.labelName)
                ?.color ?? 'ededed',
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
}
