import { Injectable } from '@nestjs/common';
import { Args, Int, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { encodeNodeId } from '../../../../lib/github/node-id.js';
import { StacksService } from '../../../../resources/pull-requests/stacks.service.js';
import type { GithubViewer } from '../../../auth/github-request.js';
import { Viewer } from '../../../auth/viewer.decorator.js';
import { sliceConnection } from '../../connection.js';
import {
  PullRequestStackEntryConnection,
  PullRequestStackEntryNode,
  PullRequestStackNode,
} from '../../types/pull-request-stack.type.js';
import { PullRequestNode } from '../../types/pull-request.type.js';
import { RepositoryNodesService } from '../repository/repository-nodes.service.js';

/** GitHub's stack objects over StacksService; the stack's id is the one REST answers as `node_id`. */
@Injectable()
export class PullRequestStackNodesService {
  constructor(
    private readonly stacks: StacksService,
    private readonly repositories: RepositoryNodesService,
  ) {}

  /** The stack a pull request is in, and its place there; both null outside a stack. */
  async ofPullRequest(pull: PullRequestNode) {
    const found = (await this.stacks.stackOf([pull.pullRequestGhostId])).get(
      pull.pullRequestGhostId,
    );
    if (!found) return { stack: null, entry: null };
    const stack = Object.assign(new PullRequestStackNode(), {
      ghostId: found.ghostId,
      repositoryGhostId: pull.repositoryGhostId,
      id: encodeNodeId('PullRequestStack', found.ghostId),
      number: found.number,
      baseRefName: found.baseRef,
      size: found.size,
    });
    return {
      stack,
      entry: this.entry(
        stack,
        pull.pullRequestGhostId,
        found.position,
        pull.number,
      ),
    };
  }

  /** A stack by its node id; null when it is gone or its repository is not the reader's to read. */
  async byId(stackGhostId: string, viewer: GithubViewer | null) {
    const row = await this.stacks.getById(stackGhostId).catch(() => null);
    if (!row) return null;
    const repository = await this.repositories
      .load(row.repositoryId, viewer)
      .catch(() => null);
    if (!repository) return null;
    return Object.assign(new PullRequestStackNode(), {
      ghostId: row.id,
      repositoryGhostId: row.repositoryId,
      id: encodeNodeId('PullRequestStack', row.id),
      number: row.number,
      baseRefName: row.baseRef,
      size: row.entries.length,
    });
  }

  /** A stack entry by its node id, `stackId:pullRequestId`; null when either is gone or unreadable. */
  async entryById(id: string, viewer: GithubViewer | null) {
    const [stackId, pullRequestId] = id.split(':');
    const stack = stackId ? await this.byId(stackId, viewer) : null;
    if (!stack) return null;
    const entries = await this.entries(stack);
    return (
      entries.find(
        (entry) =>
          entry.id ===
          encodeNodeId('PullRequestStackEntry', `${stackId}:${pullRequestId}`),
      ) ?? null
    );
  }

  async entries(stack: PullRequestStackNode) {
    const row = await this.stacks.getById(stack.ghostId).catch(() => null);
    return (row?.entries ?? []).map((entry) =>
      this.entry(stack, entry.pullRequestId, entry.position, entry.number),
    );
  }

  /** The entry's request, through the reader's access to its repository. */
  async pullRequest(
    entry: PullRequestStackEntryNode,
    viewer: GithubViewer | null,
  ) {
    const repository = await this.repositories
      .load(entry.stack.repositoryGhostId, viewer)
      .catch(() => null);
    if (!repository) return null;
    const found = await this.repositories
      .issueOrPullRequest(repository, entry.pullRequestNumber, viewer)
      .catch(() => null);
    return found?.kind === 'PullRequest' ? found : null;
  }

  private entry(
    stack: PullRequestStackNode,
    pullRequestGhostId: string,
    position: number,
    pullRequestNumber: number,
  ) {
    return Object.assign(new PullRequestStackEntryNode(), {
      id: encodeNodeId(
        'PullRequestStackEntry',
        `${stack.ghostId}:${pullRequestGhostId}`,
      ),
      position,
      pullRequestNumber,
      stack,
    });
  }
}

@Resolver(() => PullRequestNode)
@AllowAnonymous()
export class PullRequestStackFieldsResolver {
  constructor(private readonly stacks: PullRequestStackNodesService) {}

  @ResolveField(() => PullRequestStackNode, { nullable: true })
  async stack(@Parent() pull: PullRequestNode) {
    return (await this.stacks.ofPullRequest(pull)).stack;
  }

  @ResolveField(() => PullRequestStackEntryNode, { nullable: true })
  async stackEntry(@Parent() pull: PullRequestNode) {
    return (await this.stacks.ofPullRequest(pull)).entry;
  }
}

@Resolver(() => PullRequestStackNode)
@AllowAnonymous()
export class PullRequestStackResolver {
  constructor(private readonly stacks: PullRequestStackNodesService) {}

  @ResolveField(() => PullRequestStackEntryConnection)
  async entries(
    @Parent() stack: PullRequestStackNode,
    @Args('first', { type: () => Int, nullable: true }) first?: number,
    @Args('after', { type: () => String, nullable: true }) after?: string,
    @Args('last', { type: () => Int, nullable: true }) last?: number,
    // GitHub takes `before`; a stack is small enough that `after` and `last` cover it.
    @Args('before', { type: () => String, nullable: true }) _before?: string,
  ) {
    return sliceConnection(await this.stacks.entries(stack), {
      first,
      after,
      last,
    });
  }
}

@Resolver(() => PullRequestStackEntryNode)
@AllowAnonymous()
export class PullRequestStackEntryResolver {
  constructor(private readonly stacks: PullRequestStackNodesService) {}

  @ResolveField(() => PullRequestNode, { nullable: true })
  pullRequest(
    @Parent() entry: PullRequestStackEntryNode,
    @Viewer() viewer: GithubViewer | null,
  ) {
    return this.stacks.pullRequest(entry, viewer);
  }
}
