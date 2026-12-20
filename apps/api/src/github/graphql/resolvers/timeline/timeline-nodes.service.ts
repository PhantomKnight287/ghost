import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Loaders } from '../../../../lib/github/loaders.js';
import { encodeNodeId, type NodeType } from '../../../../lib/github/node-id.js';
import {
  toActorNode,
  toIssueCommentNode,
  toLabelNode,
  toPullRequestReviewNode,
  toUserNode,
} from '../../../../lib/github/nodes.js';
import { githubOrigins } from '../../../../lib/github/origins.js';
import {
  pageTimeline,
  type TimelinePageArgs,
  timelineKind,
} from '../../../../lib/github/timeline.js';
import { IssuesService } from '../../../../resources/issues/issues.service.js';
import type { GithubViewer } from '../../../auth/github-request.js';
import { PullRequestCommitNode } from '../../types/pull-request.type.js';
import type { IssueNode } from '../../types/issue.type.js';
import type { PullRequestNode } from '../../types/pull-request.type.js';
import * as Timeline from '../../types/timeline.type.js';
import { PullRequestNodesService } from '../pull-request/pull-request-nodes.service.js';
import { PullRequestStackNodesService } from '../pull-request-stack/pull-request-stack.resolver.js';
import { RepositoryNodesService } from '../repository/repository-nodes.service.js';

type TimelineItem = Awaited<
  ReturnType<IssuesService['getTimeline']>
>['timeline'][number];
type EventItem = Extract<TimelineItem, { kind: 'event' }>;
type Parent = IssueNode | PullRequestNode;
type LabelRow = Awaited<
  ReturnType<IssuesService['listLabels']>
>['labels'][number];

/** GitHub's `timelineItems` over Ghost's own timeline: the page is cut from IssuesService.getTimeline and each item becomes its GitHub type. */
@Injectable()
export class TimelineNodesService {
  constructor(
    private readonly issues: IssuesService,
    private readonly repositories: RepositoryNodesService,
    private readonly pulls: PullRequestNodesService,
    private readonly stacks: PullRequestStackNodesService,
    private readonly config: ConfigService,
  ) {}

  async timelineItems(
    parent: Parent,
    viewer: GithubViewer | null,
    loaders: Loaders,
    args: TimelinePageArgs,
  ) {
    const { timeline } = await this.issues.getTimeline({
      username: parent.ownerLogin,
      repo: parent.repoSlug,
      number: parent.number,
      requesterId: viewer?.userId,
    });
    // A commit that mentions the issue is GitHub's ReferencedEvent, which Ghost does not produce; an issue's timeline shows only what GitHub's issue timeline has.
    const candidates = timeline.filter((item) => {
      if (item.kind === 'reference' && item.sourceType === 'commit')
        return false;
      return parent.kind === 'PullRequest' || timelineKind(item)?.onIssues;
    });
    // The token's own limits apply to a reference's source, so drop the ones it cannot read before the page and its counts are cut.
    const readable = await Promise.all(
      candidates.map(async (item) =>
        item.kind === 'reference' && item.sourceIssueId
          ? !!(await this.repositories.issueById(item.sourceIssueId, viewer))
          : item.kind !== 'reference',
      ),
    );
    const shown = candidates.filter((_, index) => readable[index]);
    const page = pageTimeline(shown, args);
    // The repository's labels, read once for the page and only if a label event is on it.
    let read: Promise<LabelRow[]> | undefined;
    const labels = () =>
      (read ??= this.issues
        .listLabels({
          username: parent.ownerLogin,
          repo: parent.repoSlug,
          requesterId: viewer?.userId,
        })
        .then((result) => result.labels));
    const nodes = await Promise.all(
      page.nodes.map((item) =>
        this.node(item, parent, viewer, loaders, labels),
      ),
    );
    return {
      nodes,
      edges: nodes.map((node, index) => ({
        cursor: page.cursors[index]!,
        node,
      })),
      pageInfo: page.pageInfo,
      totalCount: page.totalCount,
      filteredCount: page.filteredCount,
      pageCount: page.pageCount,
      updatedAt: new Date(shown.at(-1)?.createdAt ?? parent.updatedAt),
    };
  }

  private async node(
    item: TimelineItem,
    parent: Parent,
    viewer: GithubViewer | null,
    loaders: Loaders,
    labels: () => Promise<LabelRow[]>,
  ): Promise<object | null> {
    const origins = githubOrigins(this.config);
    if (item.kind === 'comment') {
      const viewerLogin = viewer
        ? ((await loaders.usersById.load(viewer.userId))?.username ?? null)
        : null;
      return toIssueCommentNode(item, parent, viewerLogin);
    }
    if (item.kind === 'review') {
      const pull = parent as PullRequestNode;
      const rows = await loaders.reviewsByPullRequestId.load(
        pull.pullRequestGhostId,
      );
      const row = rows.find((review) => review.id === item.id);
      return row ? toPullRequestReviewNode(row, pull) : null;
    }
    if (item.kind === 'reference') {
      const source =
        item.sourceIssueId &&
        (await this.repositories.issueById(item.sourceIssueId, viewer));
      if (!source) return null;
      const anchor = `#ref-${item.id}`;
      return Object.assign(new Timeline.CrossReferencedEventNode(), {
        kind: 'CrossReferencedEvent',
        repositoryGhostId: parent.repositoryGhostId,
        id: encodeNodeId('CrossReferencedEvent', item.id),
        actor: await this.actor(item.actorId ?? null, loaders),
        createdAt: new Date(item.createdAt),
        referencedAt: new Date(item.createdAt),
        isCrossRepository:
          source.repositoryGhostId !== parent.repositoryGhostId,
        source,
        target: parent,
        willCloseTarget: await this.willClose(
          item.closing,
          parent,
          source,
          viewer,
        ),
        url: `${parent.url}${anchor}`,
        resourcePath: `${parent.resourcePath}${anchor}`,
      });
    }
    return this.eventNode(item, parent, viewer, loaders, origins, labels);
  }

  /** Whether merging `source` would close `parent`: an open pull request with a closing mention of an issue, landing on the default branch, which a stack's own destination decides for its members. */
  private async willClose(
    closing: boolean,
    parent: Parent,
    source: object,
    viewer: GithubViewer | null,
  ) {
    const pull = source as PullRequestNode;
    if (
      !closing ||
      parent.kind === 'PullRequest' ||
      pull.kind !== 'PullRequest'
    )
      return false;
    if (pull.state !== 'OPEN') return false;
    const [{ stack }, repository] = await Promise.all([
      this.stacks.ofPullRequest(pull),
      this.repositories.load(pull.baseRepositoryGhostId, viewer),
    ]);
    return (
      !!repository.defaultBranch &&
      (stack?.baseRefName ?? pull.baseRefName) === repository.defaultBranch
    );
  }

  private async eventNode(
    item: EventItem,
    parent: Parent,
    viewer: GithubViewer | null,
    loaders: Loaders,
    origins: ReturnType<typeof githubOrigins>,
    labels: () => Promise<LabelRow[]>,
  ) {
    const kind = timelineKind(item);
    if (!kind) return null;
    const { event } = item;
    const base = {
      kind: kind.typename,
      repositoryGhostId: parent.repositoryGhostId,
      id: encodeNodeId(kind.typename as NodeType, item.id),
      actor: await this.actor(event.actorId, loaders),
      createdAt: new Date(item.createdAt),
    };
    const pullRequest = parent.kind === 'PullRequest' ? parent : null;
    const anchor = `#event-${item.numericId}`;
    const located = {
      url: `${parent.url}${anchor}`,
      resourcePath: `${parent.resourcePath}${anchor}`,
    };
    const user = async (login: string | null) => {
      const row = login ? await loaders.usersByLogin.load(login) : null;
      return row ? toUserNode(row, origins) : null;
    };
    const fields = await (async (): Promise<object> => {
      switch (event.type) {
        case 'committed':
          return Object.assign(new PullRequestCommitNode(), {
            kind: 'PullRequestCommit',
            id: encodeNodeId(
              'PullRequestCommit',
              `${parent.ghostId}:${event.commitSha}`,
            ),
            sha: event.commitSha,
            repositoryGhostId: parent.repositoryGhostId,
            repository: {
              ghostId: parent.repositoryGhostId,
              url: parent.repositoryUrl,
              resourcePath: parent.repositoryResourcePath,
            },
            message: event.commitMessage,
            authorName: event.commitAuthorName,
            createdAt: new Date(item.createdAt),
            url: `${parent.url}/commits/${event.commitSha}`,
            resourcePath: `${parent.resourcePath}/commits/${event.commitSha}`,
          });
        case 'closed':
          return {
            ...located,
            closerCommitSha: event.sourceIssueId ? null : event.commitSha,
            closerPullRequest: await this.closer(event, viewer),
          };
        case 'renamed':
          return {
            currentTitle: event.newTitle ?? '',
            previousTitle: event.oldTitle ?? '',
          };
        case 'labeled':
        case 'unlabeled':
          return {
            label: this.label(event.labelName ?? '', parent, await labels()),
          };
        case 'assigned':
        case 'unassigned': {
          const assignee = await user(event.assigneeUsername);
          return { assignee, user: assignee };
        }
        case 'merged':
          return {
            ...located,
            pullRequest,
            commitSha: event.commitSha,
            mergeRefName: event.details?.ref ?? pullRequest?.baseRefName ?? '',
          };
        case 'ready_for_review':
        case 'converted_to_draft':
          return { ...located, pullRequest };
        case 'head_force_pushed':
          return {
            pullRequest,
            beforeSha: event.beforeSha,
            afterSha: event.commitSha,
          };
        case 'head_ref_deleted':
          return { pullRequest, headRefName: pullRequest?.headRefName ?? '' };
        case 'review_requested':
        case 'review_request_removed':
          return {
            pullRequest,
            requestedReviewer: event.requestedTeamSlug
              ? await this.pulls.teamBySlug(
                  event.requestedTeamSlug,
                  parent.repositoryGhostId,
                  viewer,
                  loaders,
                )
              : await user(event.requestedReviewerUsername),
          };
        case 'added_to_stack':
        case 'removed_from_stack':
          return {
            pullRequest,
            stackId:
              event.details?.stackNumericId === undefined
                ? null
                : String(event.details.stackNumericId),
            stackNumber: event.details?.stackNumber ?? null,
          };
        case 'base_ref_changed':
          return {
            pullRequest,
            previousRefName: event.details?.from ?? '',
            currentRefName: event.details?.to ?? '',
            databaseId: item.numericId,
          };
        case 'base_ref_deleted':
          return { pullRequest, baseRefName: event.details?.ref ?? null };
        case 'automatic_base_change_succeeded':
          return {
            pullRequest,
            oldBase: event.details?.from ?? '',
            newBase: event.details?.to ?? '',
          };
        default:
          return {};
      }
    })();
    if (fields instanceof PullRequestCommitNode) return fields;
    const Type = TYPES[kind.typename];
    return Type ? Object.assign(new Type(), base, fields) : null;
  }

  /** GitHub's closer is a pull request, never an issue, and only one the reader can read. */
  private async closer(event: EventItem['event'], viewer: GithubViewer | null) {
    if (!event.sourceIssueId || !event.sourceReadable) return null;
    const source = await this.repositories.issueById(
      event.sourceIssueId,
      viewer,
    );
    return source?.kind === 'PullRequest' ? source : null;
  }

  private async actor(actorId: string | null, loaders: Loaders) {
    const row = actorId ? await loaders.usersById.load(actorId) : null;
    return row ? toActorNode(row, githubOrigins(this.config)) : null;
  }

  /** The repository's label by that name, or one standing in for a label deleted since, so the event still names it. */
  private label(name: string, parent: Parent, labels: LabelRow[]) {
    const found = labels.find((label) => label.name === name);
    const now = new Date(0).toISOString();
    return toLabelNode(
      found ?? {
        id: `${parent.repositoryGhostId}:${name}`,
        name,
        color: 'ededed',
        description: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        url: parent.repositoryUrl,
        resourcePath: parent.repositoryResourcePath,
      },
    );
  }
}

const TYPES: Record<string, new () => object> = {
  ClosedEvent: Timeline.ClosedEventNode,
  ReopenedEvent: Timeline.ReopenedEventNode,
  RenamedTitleEvent: Timeline.RenamedTitleEventNode,
  LabeledEvent: Timeline.LabeledEventNode,
  UnlabeledEvent: Timeline.UnlabeledEventNode,
  AssignedEvent: Timeline.AssignedEventNode,
  UnassignedEvent: Timeline.UnassignedEventNode,
  MergedEvent: Timeline.MergedEventNode,
  ReadyForReviewEvent: Timeline.ReadyForReviewEventNode,
  ConvertToDraftEvent: Timeline.ConvertToDraftEventNode,
  HeadRefForcePushedEvent: Timeline.HeadRefForcePushedEventNode,
  HeadRefDeletedEvent: Timeline.HeadRefDeletedEventNode,
  ReviewRequestedEvent: Timeline.ReviewRequestedEventNode,
  ReviewRequestRemovedEvent: Timeline.ReviewRequestRemovedEventNode,
  AddedToStackEvent: Timeline.AddedToStackEventNode,
  RemovedFromStackEvent: Timeline.RemovedFromStackEventNode,
  BaseRefChangedEvent: Timeline.BaseRefChangedEventNode,
  BaseRefDeletedEvent: Timeline.BaseRefDeletedEventNode,
  AutomaticBaseChangeSucceededEvent:
    Timeline.AutomaticBaseChangeSucceededEventNode,
};
