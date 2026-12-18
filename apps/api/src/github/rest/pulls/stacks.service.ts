import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { encodeNodeId } from '../../../lib/github/node-id.js';
import { githubOrigins } from '../../../lib/github/origins.js';
import { pageOf, RestPage } from '../../../lib/github/rest.js';
import {
  type StackRow,
  type StackSummary,
  StacksService,
} from '../../../resources/pull-requests/stacks.service.js';
import type { GithubRepositoryTarget } from '../../auth/github-request.js';
import type { RepositoryNode } from '../../graphql/types/repository.type.js';
import { GithubIssuesService } from '../issues/issues.service.js';
import type {
  GithubListStacksQueryDTO,
  GithubStackDTO,
  GithubStackMinimalDTO,
} from './dto/stack.dto.js';

/** GitHub's REST pull request stacks over StacksService. */
@Injectable()
export class GithubStacksService {
  constructor(
    private readonly github: GithubIssuesService,
    private readonly stacks: StacksService,
    private readonly config: ConfigService,
  ) {}

  async list(
    { owner, repo, viewer }: GithubRepositoryTarget,
    query: GithubListStacksQueryDTO,
  ) {
    const repository = await this.github.readable(owner, repo, viewer);
    const page = pageOf(query);
    const { stacks, total } = await this.stacks.list({
      repositoryId: repository.ghostId,
      pullRequestNumber: query.pull_request,
      page: page.page,
      perPage: page.perPage,
    });
    const apiUrl = this.apiUrl(repository);
    return new RestPage<GithubStackMinimalDTO>(
      stacks.map((stack) => ({
        ...this.fields(stack, apiUrl),
        pull_requests: stack.entries.map((entry) => ({
          number: entry.number,
          state: entry.state,
          draft: entry.draft,
          merged_at: entry.mergedAt?.toISOString() ?? null,
          head: { ref: entry.headRef, sha: entry.headSha },
        })),
      })),
      page,
      total,
    );
  }

  async create(
    { owner, repo, viewer }: GithubRepositoryTarget,
    numbers: number[],
  ) {
    const { repository, viewer: signedIn } = await this.github.writable(
      owner,
      repo,
      viewer,
      'POST /repos/:owner/:repo/stacks',
    );
    return this.stack(
      repository,
      await this.stacks.create({
        repositoryId: repository.ghostId,
        actorId: signedIn.userId,
        numbers,
      }),
    );
  }

  async get(
    { owner, repo, viewer }: GithubRepositoryTarget,
    stackNumber: number,
  ) {
    const repository = await this.github.readable(owner, repo, viewer);
    return this.stack(
      repository,
      await this.stacks.get({ repositoryId: repository.ghostId, stackNumber }),
    );
  }

  async add(
    { owner, repo, viewer }: GithubRepositoryTarget,
    stackNumber: number,
    numbers: number[],
  ) {
    const { repository, viewer: signedIn } = await this.github.writable(
      owner,
      repo,
      viewer,
      'POST /repos/:owner/:repo/stacks/:stack_number/add',
    );
    return this.stack(
      repository,
      await this.stacks.add({
        repositoryId: repository.ghostId,
        actorId: signedIn.userId,
        stackNumber,
        numbers,
      }),
    );
  }

  /** Null once the stack is dissolved. */
  async unstack(
    { owner, repo, viewer }: GithubRepositoryTarget,
    stackNumber: number,
  ) {
    const { repository, viewer: signedIn } = await this.github.writable(
      owner,
      repo,
      viewer,
      'POST /repos/:owner/:repo/stacks/:stack_number/unstack',
    );
    const stack = await this.stacks.unstack({
      repositoryId: repository.ghostId,
      actorId: signedIn.userId,
      stackNumber,
    });
    return stack && this.stack(repository, stack);
  }

  /** The "Pull Request Stack" every route but the list answers. */
  private async stack(
    repository: RepositoryNode,
    stack: StackRow,
  ): Promise<GithubStackDTO> {
    const context = await this.github.context(repository, {
      logins: stack.entries.flatMap((entry) => entry.authorLogin ?? []),
      labels: [],
    });
    const apiUrl = this.apiUrl(repository);
    const repo = {
      id: repository.databaseId,
      url: apiUrl,
      name: repository.name,
    };
    return {
      ...this.fields(stack, apiUrl),
      pull_requests: stack.entries.map((entry) => ({
        id: entry.numericId,
        number: entry.number,
        url: `${apiUrl}/pulls/${entry.number}`,
        node_id: encodeNodeId('PullRequest', entry.issueNodeKey),
        html_url: `${repository.url}/pull/${entry.number}`,
        title: entry.title,
        state: entry.state,
        merged_at: entry.mergedAt?.toISOString() ?? null,
        draft: entry.draft,
        user:
          (entry.authorLogin && context.users.get(entry.authorLogin)) || null,
        head: { ref: entry.headRef, sha: entry.headSha, repo },
        base: { ref: entry.baseRef, sha: entry.baseSha, repo },
      })),
    };
  }

  /** The top-level fields the full and the minimal stack share. */
  private fields(stack: StackSummary, apiUrl: string) {
    return {
      id: stack.numericId,
      number: stack.number,
      node_id: encodeNodeId('PullRequestStack', stack.id),
      url: `${apiUrl}/stacks/${stack.number}`,
      base: { ref: stack.baseRef },
      open: stack.open,
      created_at: stack.createdAt.toISOString(),
    };
  }

  private apiUrl(repository: RepositoryNode) {
    return `${githubOrigins(this.config).api}/api/v3/repos/${repository.nameWithOwner}`;
  }
}
