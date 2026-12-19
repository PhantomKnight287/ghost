import {
  Args,
  Context,
  GraphQLISODateTime,
  Int,
  Parent,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import type { GraphqlContext } from '../../../../lib/github/loaders.js';
import { toCommitNode } from '../../../../lib/github/nodes.js';
import type { TimelinePageArgs } from '../../../../lib/github/timeline.js';
import type { GithubViewer } from '../../../auth/github-request.js';
import { Viewer } from '../../../auth/viewer.decorator.js';
import { IssueNode } from '../../types/issue.type.js';
import {
  CommitNode,
  PullRequestCommitNode,
  PullRequestNode,
} from '../../types/pull-request.type.js';
import {
  ClosedEventNode,
  Closer,
  HeadRefForcePushedEventNode,
  IssueTimelineItemsConnection,
  IssueTimelineItemsItemType,
  MergedEventNode,
  PullRequestTimelineItemsConnection,
  PullRequestTimelineItemsItemType,
} from '../../types/timeline.type.js';
import { GitObjectNodesService } from '../git-object/git-object-nodes.service.js';
import { TimelineNodesService } from './timeline-nodes.service.js';

/** The paging arguments GitHub's `timelineItems` takes, past `itemTypes`. */
function pageArgs(
  first?: number,
  after?: string,
  last?: number,
  before?: string,
  skip?: number,
  since?: Date,
): TimelinePageArgs {
  return { first, after, last, before, skip, since };
}

@Resolver(() => IssueNode)
@AllowAnonymous()
export class IssueTimelineResolver {
  constructor(private readonly timeline: TimelineNodesService) {}

  @ResolveField(() => IssueTimelineItemsConnection)
  timelineItems(
    @Parent() issue: IssueNode,
    @Viewer() viewer: GithubViewer | null,
    @Context() context: GraphqlContext,
    @Args('first', { type: () => Int, nullable: true }) first?: number,
    @Args('after', { type: () => String, nullable: true }) after?: string,
    @Args('last', { type: () => Int, nullable: true }) last?: number,
    @Args('before', { type: () => String, nullable: true }) before?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('since', { type: () => GraphQLISODateTime, nullable: true })
    since?: Date,
    @Args('itemTypes', {
      type: () => [IssueTimelineItemsItemType],
      nullable: true,
    })
    itemTypes?: string[],
  ) {
    return this.timeline.timelineItems(issue, viewer, context.loaders, {
      ...pageArgs(first, after, last, before, skip, since),
      itemTypes,
    });
  }
}

@Resolver(() => PullRequestNode)
@AllowAnonymous()
export class PullRequestTimelineResolver {
  constructor(private readonly timeline: TimelineNodesService) {}

  @ResolveField(() => PullRequestTimelineItemsConnection)
  timelineItems(
    @Parent() pull: PullRequestNode,
    @Viewer() viewer: GithubViewer | null,
    @Context() context: GraphqlContext,
    @Args('first', { type: () => Int, nullable: true }) first?: number,
    @Args('after', { type: () => String, nullable: true }) after?: string,
    @Args('last', { type: () => Int, nullable: true }) last?: number,
    @Args('before', { type: () => String, nullable: true }) before?: string,
    @Args('skip', { type: () => Int, nullable: true }) skip?: number,
    @Args('since', { type: () => GraphQLISODateTime, nullable: true })
    since?: Date,
    @Args('itemTypes', {
      type: () => [PullRequestTimelineItemsItemType],
      nullable: true,
    })
    itemTypes?: string[],
  ) {
    return this.timeline.timelineItems(pull, viewer, context.loaders, {
      ...pageArgs(first, after, last, before, skip, since),
      itemTypes,
    });
  }
}

/** What a timeline's commit carries until git is asked for the rest. */
type TimelineCommit = {
  sha: string;
  repositoryGhostId: string;
  repository: { ghostId: string; url: string; resourcePath: string };
  message: string | null;
  authorName: string | null;
  createdAt: Date;
};

/** Commits are read from git only when a query asks for them. */
@Resolver(() => ClosedEventNode)
@AllowAnonymous()
export class ClosedEventResolver {
  constructor(private readonly gitObjects: GitObjectNodesService) {}

  @ResolveField(() => Closer, { nullable: true })
  async closer(
    @Parent() event: ClosedEventNode,
    @Context() context: GraphqlContext,
  ) {
    if (event.closerPullRequest) return event.closerPullRequest;
    return event.closerCommitSha
      ? this.gitObjects.commit(
          event.repositoryGhostId,
          event.closerCommitSha,
          context,
        )
      : null;
  }
}

@Resolver(() => MergedEventNode)
@AllowAnonymous()
export class MergedEventResolver {
  constructor(private readonly gitObjects: GitObjectNodesService) {}

  @ResolveField(() => CommitNode, { nullable: true })
  commit(@Parent() event: MergedEventNode, @Context() context: GraphqlContext) {
    return event.commitSha
      ? this.gitObjects.commit(
          event.repositoryGhostId,
          event.commitSha,
          context,
        )
      : null;
  }
}

@Resolver(() => HeadRefForcePushedEventNode)
@AllowAnonymous()
export class HeadRefForcePushedEventResolver {
  constructor(private readonly gitObjects: GitObjectNodesService) {}

  @ResolveField(() => CommitNode, { nullable: true })
  beforeCommit(
    @Parent() event: HeadRefForcePushedEventNode,
    @Context() context: GraphqlContext,
  ) {
    return event.beforeSha
      ? this.gitObjects.commit(
          event.repositoryGhostId,
          event.beforeSha,
          context,
        )
      : null;
  }

  @ResolveField(() => CommitNode, { nullable: true })
  afterCommit(
    @Parent() event: HeadRefForcePushedEventNode,
    @Context() context: GraphqlContext,
  ) {
    return event.afterSha
      ? this.gitObjects.commit(event.repositoryGhostId, event.afterSha, context)
      : null;
  }
}

/** A timeline's commit carries only its sha; one from the commits connection already carries its commit. */
@Resolver(() => PullRequestCommitNode)
@AllowAnonymous()
export class PullRequestCommitResolver {
  constructor(private readonly gitObjects: GitObjectNodesService) {}

  @ResolveField(() => CommitNode)
  async commit(
    @Parent() node: PullRequestCommitNode & Partial<TimelineCommit>,
    @Context() context: GraphqlContext,
  ) {
    if (node.commit) return node.commit;
    const { sha, repositoryGhostId, repository } = node as TimelineCommit;
    // A commit force-pushed away is no longer in git; the event still names its sha, message and author.
    return (
      (await this.gitObjects.commit(repositoryGhostId, sha, context)) ??
      toCommitNode(
        {
          sha,
          authorName: node.authorName ?? '',
          authorEmail: '',
          authoredAt: node.createdAt!.toISOString(),
          committerName: node.authorName ?? '',
          committerEmail: '',
          committedAt: node.createdAt!.toISOString(),
          subject: node.message?.split('\n')[0] ?? '',
          body: node.message?.split('\n').slice(1).join('\n').trim() ?? '',
        },
        repository,
      )
    );
  }
}
