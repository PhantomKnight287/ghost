import { describe, expect, it } from 'vitest';

import {
  pageTimeline,
  type TimelineItemLike,
  timelineKind,
} from './timeline.js';

const event = (id: string, type: string, createdAt: string) => ({
  kind: 'event' as const,
  id,
  createdAt,
  event: { type },
});
const comment = (id: string, createdAt: string) => ({
  kind: 'comment' as const,
  id,
  createdAt,
});

/** One of each, a second apart, oldest first, as getTimeline sorts them. */
const items: TimelineItemLike[] = [
  event('e1', 'opened', '2026-12-19T00:00:00.000Z'),
  comment('c1', '2026-12-19T00:00:01.000Z'),
  event('e2', 'labeled', '2026-12-19T00:00:02.000Z'),
  event('e3', 'added_to_stack', '2026-12-19T00:00:03.000Z'),
  comment('c2', '2026-12-19T00:00:04.000Z'),
  event('e4', 'closed', '2026-12-19T00:00:05.000Z'),
];
const ids = (page: { nodes: { id: string }[] }) =>
  page.nodes.map((node) => node.id);

describe('timelineKind', () => {
  it("maps every kind in the spec's table, and none for opened, edited and rules_bypassed", () => {
    expect(timelineKind({ kind: 'comment' })).toEqual({
      typename: 'IssueComment',
      itemType: 'ISSUE_COMMENT',
      restEvent: 'commented',
      onIssues: true,
      isEvent: false,
    });
    expect(timelineKind({ kind: 'review' })?.typename).toBe(
      'PullRequestReview',
    );
    expect(timelineKind({ kind: 'reference' })).toMatchObject({
      typename: 'CrossReferencedEvent',
      restEvent: 'cross-referenced',
      onIssues: true,
      isEvent: false,
    });
    const events: Record<string, [string, string, boolean]> = {
      committed: ['PullRequestCommit', 'committed', false],
      closed: ['ClosedEvent', 'closed', true],
      reopened: ['ReopenedEvent', 'reopened', true],
      renamed: ['RenamedTitleEvent', 'renamed', true],
      labeled: ['LabeledEvent', 'labeled', true],
      unlabeled: ['UnlabeledEvent', 'unlabeled', true],
      assigned: ['AssignedEvent', 'assigned', true],
      unassigned: ['UnassignedEvent', 'unassigned', true],
      merged: ['MergedEvent', 'merged', false],
      ready_for_review: ['ReadyForReviewEvent', 'ready_for_review', false],
      converted_to_draft: ['ConvertToDraftEvent', 'convert_to_draft', false],
      head_force_pushed: [
        'HeadRefForcePushedEvent',
        'head_ref_force_pushed',
        false,
      ],
      head_ref_deleted: ['HeadRefDeletedEvent', 'head_ref_deleted', false],
      review_requested: ['ReviewRequestedEvent', 'review_requested', false],
      review_request_removed: [
        'ReviewRequestRemovedEvent',
        'review_request_removed',
        false,
      ],
      added_to_stack: ['AddedToStackEvent', 'added_to_stack', false],
      removed_from_stack: [
        'RemovedFromStackEvent',
        'removed_from_stack',
        false,
      ],
      base_ref_changed: ['BaseRefChangedEvent', 'base_ref_changed', false],
      base_ref_deleted: ['BaseRefDeletedEvent', 'base_ref_deleted', false],
      automatic_base_change_succeeded: [
        'AutomaticBaseChangeSucceededEvent',
        'automatic_base_change_succeeded',
        false,
      ],
    };
    for (const [type, [typename, restEvent, onIssues]] of Object.entries(
      events,
    ))
      expect(timelineKind({ kind: 'event', event: { type } })).toEqual({
        typename,
        itemType: typename.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase(),
        restEvent,
        onIssues,
        isEvent: type !== 'committed',
      });
    for (const type of ['opened', 'edited', 'rules_bypassed'])
      expect(timelineKind({ kind: 'event', event: { type } })).toBeNull();
  });
});

describe('pageTimeline', () => {
  it('treats null counts as omitted', () => {
    expect(ids(pageTimeline(items, { first: null, last: 2 }))).toEqual(
      ids(pageTimeline(items, { last: 2 })),
    );
    expect(pageTimeline(items, { last: null }).nodes.length).toBeGreaterThan(0);
  });

  it('filters by itemTypes and since, counting before and after', () => {
    const page = pageTimeline(items, {
      itemTypes: ['ISSUE_COMMENT', 'CLOSED_EVENT'],
      since: new Date('2026-12-19T00:00:02.000Z'),
    });
    expect(ids(page)).toEqual(['c2', 'e4']);
    // opened has no GitHub type, so it is never counted
    expect(page).toMatchObject({
      totalCount: 5,
      filteredCount: 2,
      pageCount: 2,
    });
  });

  it('pages forward with first and after', () => {
    const first = pageTimeline(items, { first: 2 });
    expect(ids(first)).toEqual(['c1', 'e2']);
    expect(first.pageInfo).toMatchObject({
      hasNextPage: true,
      hasPreviousPage: false,
    });
    const second = pageTimeline(items, {
      first: 2,
      after: first.pageInfo.endCursor!,
    });
    expect(ids(second)).toEqual(['e3', 'c2']);
    const third = pageTimeline(items, {
      first: 2,
      after: second.pageInfo.endCursor!,
    });
    expect(ids(third)).toEqual(['e4']);
    expect(third.pageInfo).toMatchObject({
      hasNextPage: false,
      hasPreviousPage: true,
    });
  });

  it('an after cursor survives an item inserted before it', () => {
    const first = pageTimeline(items, { first: 2 });
    const grown = [
      ...items.slice(0, 2),
      comment('c0', '2026-12-19T00:00:01.500Z'),
      ...items.slice(2),
    ];
    expect(
      ids(pageTimeline(grown, { first: 2, after: first.pageInfo.endCursor! })),
    ).toEqual(['e3', 'c2']);
  });

  it('last without before answers the newest items in order', () => {
    const page = pageTimeline(items, { last: 2 });
    expect(ids(page)).toEqual(['c2', 'e4']);
    expect(page.pageInfo).toMatchObject({
      hasNextPage: false,
      hasPreviousPage: true,
    });
    expect(
      ids(pageTimeline(items, { last: 2, before: page.pageInfo.startCursor! })),
    ).toEqual(['e2', 'e3']);
  });

  it('skip drops from the front of the filtered list', () => {
    expect(ids(pageTimeline(items, { skip: 3, first: 1 }))).toEqual(['c2']);
  });

  it('answers an empty page for an itemTypes value no item has', () => {
    const page = pageTimeline(items, { itemTypes: ['MENTIONED_EVENT'] });
    expect(page).toMatchObject({
      nodes: [],
      filteredCount: 0,
      pageCount: 0,
      pageInfo: { startCursor: null, endCursor: null },
    });
  });

  it('defaults to 30 items and caps at 100', () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      comment(`c${i}`, new Date(Date.UTC(2026, 11, 19, 0, 0, i)).toISOString()),
    );
    expect(pageTimeline(many, {}).pageCount).toBe(30);
    expect(pageTimeline(many, { first: 500 }).pageCount).toBe(100);
  });
});
