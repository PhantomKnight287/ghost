import {
  createUnionType,
  Field,
  GraphQLISODateTime,
  ID,
  Int,
  ObjectType,
  registerEnumType,
  type ReturnTypeFunc,
} from '@nestjs/graphql';

import {
  ISSUE_TIMELINE_ITEM_TYPES,
  ISSUE_TIMELINE_MEMBERS,
  PULL_REQUEST_TIMELINE_ITEM_TYPES,
  PULL_REQUEST_TIMELINE_MEMBERS,
  UNPRODUCED_TIMELINE_MEMBERS,
} from '../../../lib/github/timeline-schema.js';
import { PageInfo } from '../connection.js';
import { BigIntString, URI } from '../scalars.js';
import { IssueCommentNode } from './issue-comment.type.js';
import { IssueNode } from './issue.type.js';
import { LabelNode } from './label.type.js';
import { Actor, Node, UniformResourceLocatable } from './node.interface.js';
import {
  CommitNode,
  PullRequestCommitNode,
  PullRequestNode,
  PullRequestReviewNode,
  PullRequestReviewThreadNode,
  RequestedReviewer,
} from './pull-request.type.js';
import { UserNode } from './user.type.js';

/** What every timeline event Ghost produces carries; `kind` names its GitHub type for the unions, and `repositoryGhostId` lets a commit field load lazily. */
@ObjectType({ isAbstract: true })
abstract class TimelineEvent {
  kind: string;
  repositoryGhostId: string;

  @Field(() => ID)
  id: string;

  @Field(() => Actor, { nullable: true })
  actor: Actor | null;

  @Field(() => GraphQLISODateTime)
  createdAt: Date;
}

/** An event that belongs to a pull request. */
@ObjectType({ isAbstract: true })
abstract class PullRequestEvent extends TimelineEvent {
  @Field(() => PullRequestNode)
  pullRequest: PullRequestNode;
}

export const Closer = createUnionType({
  name: 'Closer',
  types: () => [CommitNode, PullRequestNode] as const,
  resolveType: (value: { kind: string }) => value.kind,
});

const ReferencedSubject = createUnionType({
  name: 'ReferencedSubject',
  types: () => [IssueNode, PullRequestNode] as const,
  resolveType: (value: { kind: string }) => value.kind,
});

const Assignee = createUnionType({
  name: 'Assignee',
  types: () => [UserNode] as const,
  resolveType: (value: { kind: string }) => value.kind,
});

@ObjectType('ClosedEvent', {
  implements: () => [Node, UniformResourceLocatable],
})
export class ClosedEventNode extends TimelineEvent {
  /** The closing commit, loaded when asked for; null when a pull request closed it or nothing did. */
  closerCommitSha: string | null;
  /** The closing request when the reader can read it. */
  closerPullRequest: IssueNode | PullRequestNode | null;

  @Field(() => URI)
  url: string;

  @Field(() => URI)
  resourcePath: string;
}

@ObjectType('ReopenedEvent', { implements: () => [Node] })
export class ReopenedEventNode extends TimelineEvent {}

@ObjectType('RenamedTitleEvent', { implements: () => [Node] })
export class RenamedTitleEventNode extends TimelineEvent {
  @Field()
  currentTitle: string;

  @Field()
  previousTitle: string;
}

@ObjectType('LabeledEvent', { implements: () => [Node] })
export class LabeledEventNode extends TimelineEvent {
  @Field(() => LabelNode)
  label: LabelNode;
}

@ObjectType('UnlabeledEvent', { implements: () => [Node] })
export class UnlabeledEventNode extends TimelineEvent {
  @Field(() => LabelNode)
  label: LabelNode;
}

@ObjectType('AssignedEvent', { implements: () => [Node] })
export class AssignedEventNode extends TimelineEvent {
  @Field(() => Assignee, { nullable: true })
  assignee: UserNode | null;

  @Field(() => UserNode, { nullable: true })
  user: UserNode | null;
}

@ObjectType('UnassignedEvent', { implements: () => [Node] })
export class UnassignedEventNode extends TimelineEvent {
  @Field(() => Assignee, { nullable: true })
  assignee: UserNode | null;

  @Field(() => UserNode, { nullable: true })
  user: UserNode | null;
}

@ObjectType('MergedEvent', {
  implements: () => [Node, UniformResourceLocatable],
})
export class MergedEventNode extends PullRequestEvent {
  commitSha: string | null;

  @Field()
  mergeRefName: string;

  @Field(() => URI)
  url: string;

  @Field(() => URI)
  resourcePath: string;
}

@ObjectType('ReadyForReviewEvent', {
  implements: () => [Node, UniformResourceLocatable],
})
export class ReadyForReviewEventNode extends PullRequestEvent {
  @Field(() => URI)
  url: string;

  @Field(() => URI)
  resourcePath: string;
}

@ObjectType('ConvertToDraftEvent', {
  implements: () => [Node, UniformResourceLocatable],
})
export class ConvertToDraftEventNode extends PullRequestEvent {
  @Field(() => URI)
  url: string;

  @Field(() => URI)
  resourcePath: string;
}

@ObjectType('HeadRefForcePushedEvent', { implements: () => [Node] })
export class HeadRefForcePushedEventNode extends PullRequestEvent {
  beforeSha: string | null;
  afterSha: string | null;
}

@ObjectType('HeadRefDeletedEvent', { implements: () => [Node] })
export class HeadRefDeletedEventNode extends PullRequestEvent {
  @Field()
  headRefName: string;
}

@ObjectType('ReviewRequestedEvent', { implements: () => [Node] })
export class ReviewRequestedEventNode extends PullRequestEvent {
  @Field(() => RequestedReviewer, { nullable: true })
  requestedReviewer: object | null;
}

@ObjectType('ReviewRequestRemovedEvent', { implements: () => [Node] })
export class ReviewRequestRemovedEventNode extends PullRequestEvent {
  @Field(() => RequestedReviewer, { nullable: true })
  requestedReviewer: object | null;
}

@ObjectType('AddedToStackEvent', { implements: () => [Node] })
export class AddedToStackEventNode extends TimelineEvent {
  @Field(() => PullRequestNode, { nullable: true })
  pullRequest: PullRequestNode | null;

  @Field(() => BigIntString, { nullable: true })
  stackId: string | null;

  @Field(() => Int, { nullable: true })
  stackNumber: number | null;
}

@ObjectType('RemovedFromStackEvent', { implements: () => [Node] })
export class RemovedFromStackEventNode extends TimelineEvent {
  @Field(() => PullRequestNode, { nullable: true })
  pullRequest: PullRequestNode | null;

  @Field(() => BigIntString, { nullable: true })
  stackId: string | null;

  @Field(() => Int, { nullable: true })
  stackNumber: number | null;
}

@ObjectType('BaseRefChangedEvent', { implements: () => [Node] })
export class BaseRefChangedEventNode extends PullRequestEvent {
  @Field()
  currentRefName: string;

  @Field()
  previousRefName: string;

  @Field(() => Int, { nullable: true })
  databaseId: number | null;
}

@ObjectType('BaseRefDeletedEvent', { implements: () => [Node] })
export class BaseRefDeletedEventNode extends TimelineEvent {
  @Field(() => PullRequestNode, { nullable: true })
  pullRequest: PullRequestNode | null;

  @Field(() => String, { nullable: true })
  baseRefName: string | null;
}

@ObjectType('AutomaticBaseChangeSucceededEvent', { implements: () => [Node] })
export class AutomaticBaseChangeSucceededEventNode extends PullRequestEvent {
  @Field()
  newBase: string;

  @Field()
  oldBase: string;
}

@ObjectType('CrossReferencedEvent', {
  implements: () => [Node, UniformResourceLocatable],
})
export class CrossReferencedEventNode extends TimelineEvent {
  @Field()
  isCrossRepository: boolean;

  @Field(() => GraphQLISODateTime)
  referencedAt: Date;

  @Field(() => ReferencedSubject)
  source: IssueNode | PullRequestNode;

  @Field(() => ReferencedSubject)
  target: IssueNode | PullRequestNode;

  @Field()
  willCloseTarget: boolean;

  @Field(() => URI)
  url: string;

  @Field(() => URI)
  resourcePath: string;
}

/** A GitHub timeline type Ghost never produces, so a query naming it in a fragment or in `itemTypes` still validates. */
function unproduced(name: string) {
  if (name === 'PullRequestRevisionMarker') {
    @ObjectType(name)
    class Marker {
      @Field(() => GraphQLISODateTime)
      createdAt: Date;
    }
    return Marker;
  }
  @ObjectType(name, { implements: () => [Node] })
  class Unproduced {
    @Field(() => ID)
    id: string;
  }
  return Unproduced;
}

const PRODUCED: Record<string, object> = {
  IssueComment: IssueCommentNode,
  PullRequestReview: PullRequestReviewNode,
  PullRequestReviewThread: PullRequestReviewThreadNode,
  PullRequestCommit: PullRequestCommitNode,
  ClosedEvent: ClosedEventNode,
  ReopenedEvent: ReopenedEventNode,
  RenamedTitleEvent: RenamedTitleEventNode,
  LabeledEvent: LabeledEventNode,
  UnlabeledEvent: UnlabeledEventNode,
  AssignedEvent: AssignedEventNode,
  UnassignedEvent: UnassignedEventNode,
  MergedEvent: MergedEventNode,
  ReadyForReviewEvent: ReadyForReviewEventNode,
  ConvertToDraftEvent: ConvertToDraftEventNode,
  HeadRefForcePushedEvent: HeadRefForcePushedEventNode,
  HeadRefDeletedEvent: HeadRefDeletedEventNode,
  ReviewRequestedEvent: ReviewRequestedEventNode,
  ReviewRequestRemovedEvent: ReviewRequestRemovedEventNode,
  AddedToStackEvent: AddedToStackEventNode,
  RemovedFromStackEvent: RemovedFromStackEventNode,
  BaseRefChangedEvent: BaseRefChangedEventNode,
  BaseRefDeletedEvent: BaseRefDeletedEventNode,
  AutomaticBaseChangeSucceededEvent: AutomaticBaseChangeSucceededEventNode,
  CrossReferencedEvent: CrossReferencedEventNode,
};

const MEMBERS: Record<string, object> = {
  ...Object.fromEntries(
    UNPRODUCED_TIMELINE_MEMBERS.filter((name) => !(name in PRODUCED)).map(
      (name) => [name, unproduced(name)],
    ),
  ),
  ...PRODUCED,
};

const membersOf = (names: readonly string[]) =>
  names.map((name) => MEMBERS[name]!) as unknown as [object, ...object[]];

export const PullRequestTimelineItems = createUnionType({
  name: 'PullRequestTimelineItems',
  types: () => membersOf(PULL_REQUEST_TIMELINE_MEMBERS) as never,
  resolveType: (value: { kind: string }) => value.kind,
});

export const IssueTimelineItems = createUnionType({
  name: 'IssueTimelineItems',
  types: () => membersOf(ISSUE_TIMELINE_MEMBERS) as never,
  resolveType: (value: { kind: string }) => value.kind,
});

export const PullRequestTimelineItemsItemType = Object.fromEntries(
  PULL_REQUEST_TIMELINE_ITEM_TYPES.map((value) => [value, value]),
);
registerEnumType(PullRequestTimelineItemsItemType, {
  name: 'PullRequestTimelineItemsItemType',
});

export const IssueTimelineItemsItemType = Object.fromEntries(
  ISSUE_TIMELINE_ITEM_TYPES.map((value) => [value, value]),
);
registerEnumType(IssueTimelineItemsItemType, {
  name: 'IssueTimelineItemsItemType',
});

/** GitHub's timeline connection: its counts come before and after `itemTypes` and `since`. */
function TimelineConnection(name: string, union: object) {
  @ObjectType(`${name}Edge`)
  class Edge {
    @Field()
    cursor: string;

    @Field((() => union) as ReturnTypeFunc, { nullable: true })
    node: object | null;
  }

  @ObjectType(`${name}Connection`)
  class TimelineItemsConnection {
    @Field(() => [Edge], { nullable: 'itemsAndList' })
    edges: Edge[];

    @Field((() => [union]) as ReturnTypeFunc, { nullable: 'itemsAndList' })
    nodes: object[];

    @Field(() => PageInfo)
    pageInfo: PageInfo;

    @Field(() => Int)
    totalCount: number;

    @Field(() => Int)
    filteredCount: number;

    @Field(() => Int)
    pageCount: number;

    @Field(() => GraphQLISODateTime)
    updatedAt: Date;
  }
  return TimelineItemsConnection;
}

export const PullRequestTimelineItemsConnection = TimelineConnection(
  'PullRequestTimelineItems',
  PullRequestTimelineItems,
);
export const IssueTimelineItemsConnection = TimelineConnection(
  'IssueTimelineItems',
  IssueTimelineItems,
);
