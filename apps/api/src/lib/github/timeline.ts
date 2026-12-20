/** How GitHub names one kind of Ghost timeline item: its GraphQL type and `itemTypes` value, its REST `event`, whether issues show it as well as pull requests, and whether REST `/events` lists it. */
export type TimelineKind = {
  typename: string;
  itemType: string;
  restEvent: string;
  onIssues: boolean;
  isEvent: boolean;
};

export type TimelineItemLike = {
  kind: 'comment' | 'review' | 'reference' | 'event';
  id: string;
  createdAt: string;
  event?: { type: string };
};

export type TimelinePageArgs = {
  first?: number | null;
  after?: string | null;
  last?: number | null;
  before?: string | null;
  skip?: number;
  since?: Date;
  itemTypes?: string[];
};

const DEFAULT_PAGE = 30;
const MAX_PAGE = 100;

function kind(
  typename: string,
  restEvent: string,
  onIssues: boolean,
  isEvent = true,
): TimelineKind {
  return {
    typename,
    itemType: typename.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase(),
    restEvent,
    onIssues,
    isEvent,
  };
}

const ITEMS = {
  comment: kind('IssueComment', 'commented', true, false),
  review: kind('PullRequestReview', 'reviewed', false, false),
  reference: kind('CrossReferencedEvent', 'cross-referenced', true, false),
};

// Ghost events GitHub has no timeline type for (opened, edited, rules_bypassed) are left out.
const EVENTS: Record<string, TimelineKind> = {
  committed: kind('PullRequestCommit', 'committed', false, false),
  closed: kind('ClosedEvent', 'closed', true),
  reopened: kind('ReopenedEvent', 'reopened', true),
  renamed: kind('RenamedTitleEvent', 'renamed', true),
  labeled: kind('LabeledEvent', 'labeled', true),
  unlabeled: kind('UnlabeledEvent', 'unlabeled', true),
  assigned: kind('AssignedEvent', 'assigned', true),
  unassigned: kind('UnassignedEvent', 'unassigned', true),
  merged: kind('MergedEvent', 'merged', false),
  ready_for_review: kind('ReadyForReviewEvent', 'ready_for_review', false),
  converted_to_draft: kind('ConvertToDraftEvent', 'convert_to_draft', false),
  head_force_pushed: kind(
    'HeadRefForcePushedEvent',
    'head_ref_force_pushed',
    false,
  ),
  head_ref_deleted: kind('HeadRefDeletedEvent', 'head_ref_deleted', false),
  review_requested: kind('ReviewRequestedEvent', 'review_requested', false),
  review_request_removed: kind(
    'ReviewRequestRemovedEvent',
    'review_request_removed',
    false,
  ),
  added_to_stack: kind('AddedToStackEvent', 'added_to_stack', false),
  removed_from_stack: kind(
    'RemovedFromStackEvent',
    'removed_from_stack',
    false,
  ),
  base_ref_changed: kind('BaseRefChangedEvent', 'base_ref_changed', false),
  base_ref_deleted: kind('BaseRefDeletedEvent', 'base_ref_deleted', false),
  automatic_base_change_succeeded: kind(
    'AutomaticBaseChangeSucceededEvent',
    'automatic_base_change_succeeded',
    false,
  ),
};

/** The Ghost event types GitHub lists as issue events, which REST `/events` serves. */
export const GITHUB_EVENT_TYPES = Object.entries(EVENTS)
  .filter(([, kind]) => kind.isEvent)
  .map(([type]) => type);

export function timelineKind(
  item: Pick<TimelineItemLike, 'kind' | 'event'>,
): TimelineKind | null {
  if (item.kind !== 'event') return ITEMS[item.kind];
  return EVENTS[item.event?.type ?? ''] ?? null;
}

/** A cursor names an item by where it sorts, not by its index, so one stays valid while items are added before it. */
function cursorOf(item: TimelineItemLike) {
  return Buffer.from(`${item.createdAt}|${item.id}`).toString('base64url');
}

function sortKey(cursor: string) {
  return Buffer.from(cursor, 'base64url').toString('utf8');
}

/** Pages a timeline sorted oldest first the way GitHub's `timelineItems` does: `since` and `itemTypes` filter, `after` and `before` cut, `skip` drops from the front, `first` or `last` take; items with no GitHub kind are never counted. */
export function pageTimeline<T extends TimelineItemLike>(
  items: T[],
  args: TimelinePageArgs,
) {
  // GraphQL hands an omitted argument over as null as often as undefined.
  const { after, before, skip, since, itemTypes } = args;
  const first = args.first ?? undefined;
  const last = args.last ?? undefined;
  const known = items.filter((item) => timelineKind(item) !== null);
  const filtered = known.filter(
    (item) =>
      (!since || new Date(item.createdAt) >= since) &&
      (!itemTypes || itemTypes.includes(timelineKind(item)!.itemType)),
  );
  const key = (item: T) => `${item.createdAt}|${item.id}`;
  let start = 0;
  let end = filtered.length;
  if (after) {
    const from = sortKey(after);
    start = filtered.findIndex((item) => key(item) > from);
    if (start === -1) start = filtered.length;
  }
  if (before) {
    const to = sortKey(before);
    const index = filtered.findIndex((item) => key(item) >= to);
    end = index === -1 ? filtered.length : index;
  }
  start = Math.min(end, start + (skip ?? 0));
  const size = (n: number) => Math.min(Math.max(n, 0), MAX_PAGE);
  if (last !== undefined && first === undefined)
    start = Math.max(start, end - size(last));
  else end = Math.min(end, start + size(first ?? DEFAULT_PAGE));
  const nodes = filtered.slice(start, end);
  const cursors = nodes.map(cursorOf);
  return {
    nodes,
    cursors,
    pageInfo: {
      hasNextPage: end < filtered.length,
      hasPreviousPage: start > 0,
      startCursor: cursors[0] ?? null,
      endCursor: cursors.at(-1) ?? null,
    },
    totalCount: known.length,
    filteredCount: filtered.length,
    pageCount: nodes.length,
  };
}
