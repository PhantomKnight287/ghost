# Stacked pull requests, part 3: the timeline in GitHub's APIs, stack fields in GraphQL, and stack webhooks

Issue: #335. Part 3 of four (see [part 1](2026-12-15-stacked-pull-requests-design.md) and [part 2](2026-12-19-stacked-pull-requests-part-2-design.md)).

## Intent

Ghost does whatever GitHub does. Parts 1 and 2 record stack events (`added_to_stack`, `removed_from_stack`, `base_ref_changed`, `base_ref_deleted`, `automatic_base_change_succeeded`), but they reach only Ghost's own API and web app. GitHub exposes them through its timeline, and Ghost serves no GitHub timeline at all. GraphQL has no `timelineItems`, and REST has no `/issues/{n}/timeline` or `/issues/{n}/events`. So this part builds the GitHub timeline as a whole, in GraphQL and REST, with the stack events in it. It also adds GraphQL's `stack` and `stackEntry`, and the `pull_request.stacked` webhook. The user chose to ship the whole timeline here rather than postpone it.

## What GitHub does (observed 2026-12-19)

Observed on a private github.com repository, API version `2026-03-10`.

**GraphQL.** `PullRequest.stack: PullRequestStack` and `PullRequest.stackEntry: PullRequestStackEntry` are both null for a request in no stack.

- `PullRequestStack` has `id: ID!`, `number: Int!`, `baseRefName: String!`, `size: Int!` and `entries: PullRequestStackEntryConnection!`.
- `PullRequestStackEntry` has `id: ID!`, `position: Int!`, `pullRequest: PullRequest` and `stack: PullRequestStack`.
- `Repository` has no stack fields.

**`timelineItems(first, after, last, before, skip, since, itemTypes)`** is on `Issue` and `PullRequest`. It returns a connection with these fields:

- `nodes` and `edges`
- `pageInfo`
- `totalCount`, the items before filtering
- `filteredCount`, the items after `itemTypes` and `since`
- `pageCount`, the items on this page
- `updatedAt`

The unions are `PullRequestTimelineItems` (82 members) and `IssueTimelineItems` (51 members). The `itemTypes` enums are `PullRequestTimelineItemsItemType` and `IssueTimelineItemsItemType`.

The stack items:

- `AddedToStackEvent` and `RemovedFromStackEvent`: `actor`, `createdAt`, `id` (prefixes `ATSE_` and `RFSE_`), `pullRequest`, `stackId: BigInt` (the stack's REST `id`, for example `"5485076"`) and `stackNumber: Int`.
- `BaseRefDeletedEvent`: `actor`, `baseRefName`, `createdAt`, `id` (`BRDE_`) and `pullRequest`.
- `AutomaticBaseChangeSucceededEvent`: `actor`, `createdAt`, `id` (`ABCSE_`), `newBase`, `oldBase` and `pullRequest`.
- `BaseRefChangedEvent`: `actor`, `createdAt`, `currentRefName`, `previousRefName`, `databaseId`, `id` and `pullRequest`.

**REST.** `GET /repos/{o}/{r}/issues/{n}/timeline` and `GET /repos/{o}/{r}/issues/{n}/events` serve the stack events with the generic event fields only: `id`, `node_id`, `url`, `actor`, `event`, `commit_id: null`, `commit_url: null`, `created_at` and `performed_via_github_app`. There is no stack number and no old or new base. The `url` is `…/issues/events/{id}`.

**Webhooks.** `pull_request` with `action: "stacked"` fires once for each request that joins a stack: two deliveries when a stack of two is created, and one more for each request `add` puts on top. Nothing fires on `unstack`.

- A `stacked` delivery carries a top-level `stack` and the same object in `pull_request.stack`: `{ id, number, base: { ref, sha }, size, position }`, which is the REST pull request's `stack`.
- Every other `pull_request` delivery carries `pull_request.stack`, which is null outside a stack, and no top-level `stack`.

## Goals

- `timelineItems` on GraphQL `Issue` and `PullRequest`, with GitHub's arguments, connection fields, union members and `itemTypes`, for every item Ghost records.
- REST `GET /issues/{n}/timeline`, `GET /issues/{n}/events`, `GET /issues/events/{event_id}` and `GET /issues/events` (the repository's), in GitHub's shapes.
- `PullRequest.stack` and `PullRequest.stackEntry`, and the `PullRequestStack` and `PullRequestStackEntry` types, resolvable through `node(id:)`.
- A `pull_request.stacked` webhook event, and `stack` on the pull request in Ghost's webhook bodies.

## Non-goals

- GitHub timeline items for things Ghost does not record, such as `MentionedEvent`, `SubscribedEvent`, `ReferencedEvent` (commit references), `MilestonedEvent`, `ProjectV2…`, `LockedEvent`, `PinnedEvent`, `TransferredEvent`, `DeployedEvent`, `AutoMerge…` and `AutomaticBaseChangeFailedEvent`. Their union members and `itemTypes` values exist, so a query naming them works, but they never appear.
- Ghost events that have no GitHub counterpart (`opened`, `edited`, `rules_bypassed`) do not appear in the GitHub timeline. Ghost's own timeline keeps them.
- GitHub-format webhooks. Ghost's webhooks keep their own format ([webhooks](../../webhooks.md)); this part adds the stack fields to it.
- The deprecated `PullRequest.timeline` and `Issue.timeline` connections.
- A paged SQL timeline query. See Approaches.
- The web app: part 4.

## Anti-goals

- Two definitions of the timeline that can disagree. GitHub's views translate Ghost's own timeline.
- A query from `gh` or a GitHub client that errors on a valid `itemTypes` value because Ghost lacks the type.
- A timeline that shows an item the requester cannot read, such as a cross-reference from a private repository.

## Constraints

- [Code standards](../../code-standards.md). The GitHub layer only translates ([0040](../../0040-github-compatibility-is-a-translation-layer.md)); `IssuesService.getTimeline` stays the one source of the timeline, and anything the translation needs that the timeline item lacks is added to it, not queried again in the GitHub layer.
- Events go through the outbox ([0029](../../0029-events-go-through-an-outbox.md)); `pull_request.stacked` is published in the transaction that stacks the request.
- Field and type names are copied from GitHub's live schema; `schema-conformance.spec.ts` checks them. Every new REST route is added to `openapi.spec.ts` and the gh capture.
- Node ids use `lib/github/node-id.ts`, with GitHub's prefixes where the observation above shows them.

## Approaches

1. **Translate Ghost's timeline (chosen by the user).** `timelineItems` and the REST routes call `IssuesService.getTimeline`. They then map each item to GitHub's type, filter by `itemTypes`/`since`, and page in memory. There is one definition of the timeline, and the GitHub layer only translates. Every page reads the whole timeline, which is slow for a request with thousands of commits; it can move to approach 2 later.
2. **A paged SQL timeline.** One query unions comments, events, reviews and references, with filtering and keyset paging in the database. It is efficient, but it is a second definition of the timeline that must stay in step with the web app's.

## Design

### The timeline items

`IssuesService.getTimeline` stays as it is for the web app. Each item gains what GitHub's view needs and that it now lacks: the actor's id (not only the username), the event's numeric id for REST and node ids, and the stack event's numeric stack id. Every item keeps a stable order key (`createdAt`, then id) that cursors encode.

How each Ghost item maps:

| Ghost item                                    | GraphQL type (`itemTypes` value)                     | REST `event`                                  |
| --------------------------------------------- | ---------------------------------------------------- | --------------------------------------------- |
| comment                                       | `IssueComment` (`ISSUE_COMMENT`)                     | `commented` (timeline only)                   |
| review (submitted)                            | `PullRequestReview` (`PULL_REQUEST_REVIEW`)          | `reviewed` (timeline only)                    |
| reference                                     | `CrossReferencedEvent` (`CROSS_REFERENCED_EVENT`)    | `cross-referenced` (timeline only)            |
| `committed`                                   | `PullRequestCommit` (`PULL_REQUEST_COMMIT`)          | `committed` (timeline only)                   |
| `closed`                                      | `ClosedEvent`, with `closer` from the source request | `closed`                                      |
| `reopened`                                    | `ReopenedEvent`                                      | `reopened`                                    |
| `renamed`                                     | `RenamedTitleEvent`                                  | `renamed` with `rename: { from, to }`         |
| `labeled` / `unlabeled`                       | `LabeledEvent` / `UnlabeledEvent`                    | `labeled` / `unlabeled` with `label`          |
| `assigned` / `unassigned`                     | `AssignedEvent` / `UnassignedEvent`                  | `assigned` / `unassigned` with `assignee`     |
| `merged`                                      | `MergedEvent`                                        | `merged`                                      |
| `ready_for_review`                            | `ReadyForReviewEvent`                                | `ready_for_review`                            |
| `converted_to_draft`                          | `ConvertToDraftEvent`                                | `convert_to_draft`                            |
| `head_force_pushed`                           | `HeadRefForcePushedEvent`                            | `head_ref_force_pushed`                       |
| `head_ref_deleted`                            | `HeadRefDeletedEvent`                                | `head_ref_deleted`                            |
| `review_requested` / `review_request_removed` | `ReviewRequestedEvent` / `ReviewRequestRemovedEvent` | `review_requested` / `review_request_removed` |
| `added_to_stack` / `removed_from_stack`       | `AddedToStackEvent` / `RemovedFromStackEvent`        | `added_to_stack` / `removed_from_stack`       |
| `base_ref_changed`                            | `BaseRefChangedEvent`                                | `base_ref_changed`                            |
| `base_ref_deleted`                            | `BaseRefDeletedEvent`                                | `base_ref_deleted`                            |
| `automatic_base_change_succeeded`             | `AutomaticBaseChangeSucceededEvent`                  | `automatic_base_change_succeeded`             |
| `opened`, `edited`, `rules_bypassed`          | not shown                                            | not shown                                     |

Each type's fields come from GitHub's schema. A field Ghost has no value for answers null where GitHub's type allows it, and GitHub's documented default where it does not. `Issue.timelineItems` offers only the members of `IssueTimelineItems`.

**Commits.** A `committed` row stores only the sha, message and author name. _(Builder-check call.)_ `getTimeline` does not read git. The GitHub layer pages first, then resolves only the commits on that page through the commit lookup Ghost's REST commit routes already use. In GraphQL, `PullRequestCommit.commit` resolves to the existing `Commit` object, so git is read only when a query asks for it. In REST, the page's `committed` items carry GitHub's full shape: author and committer with email and date, `tree`, `parents`, `html_url` and `verification`. A commit the repository no longer has answers what the row stores and null for the rest.

**What the reader can see.** _(Builder-check call, as GitHub does.)_ A `ClosedEvent.closer`, or a REST `closed` event's `commit_id` and `source`, that points into a repository the reader cannot read is null, and the event stays. A team in a `review_requested` item that the reader cannot see is null. Cross-references are already filtered per reader. `getTimeline` gains the per-reader check for event sources, beside the existing one for mentions.

### GraphQL

`timelineItems` resolves on `Issue` and `PullRequest`:

- Arguments: `first`, `after`, `last`, `before`, `skip`, `since`, `itemTypes`.
- Connection fields: `nodes`, `edges { cursor node }`, `pageInfo`, `totalCount`, `filteredCount`, `pageCount`, `updatedAt`. `updatedAt` is the newest item's time, or the issue's when it has no items.

Ghost's other GraphQL connections cap and default their page sizes; `timelineItems` follows the same rule. Every member of both unions and every `itemTypes` value is declared, including those Ghost never produces (see Non-goals). Those that exist only as union members can be declared with only the fields GitHub's schema requires.

`PullRequest.stack` and `PullRequest.stackEntry` resolve from `StacksService` and are null outside a stack:

- `PullRequestStack`: `id` (`PRS_`, as REST already encodes), `number`, `baseRefName`, `size`, `entries(first, after, …)`.
- `PullRequestStackEntry`: `id`, `position`, `pullRequest`, `stack`.

Both resolve through `node(id:)`. A request's stack data is loaded once per page of requests, as REST does with `stackOf`.

### REST

| Route                                         | Answers                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /repos/{o}/{r}/issues/{n}/timeline`      | Every item in the table, in GitHub's timeline shapes, paged with `per_page` and `page` and a `Link` header |
| `GET /repos/{o}/{r}/issues/{n}/events`        | Only the issue events: no comments, reviews, commits or cross-references, as on GitHub                     |
| `GET /repos/{o}/{r}/issues/events/{event_id}` | One event, with its `issue`                                                                                |
| `GET /repos/{o}/{r}/issues/events`            | The repository's events, newest first, each with its `issue`                                               |

Events carry `id`, `node_id`, `url`, `actor`, `event`, `commit_id`, `commit_url`, `created_at` and `performed_via_github_app`, plus their kind's fields (`label`, `assignee`, `rename`, `requested_reviewer`, `requested_team`, `review_requester`, `source`). Stack events carry only the generic fields, as observed. Reads need the issue to be readable, as the issue routes do.

**Event ids.** `issue_event` gains a `numericId` (an identity column, backfilled), the same pattern as `pullRequestReview.numericId`. It is the REST `id`, and the source of the node ids.

**The repository's events and one event.** _(Builder-check call.)_ `IssuesService` gains a repository-scoped, paged read of `issue_event` rows (newest first, only issues the reader can read), and a read of one event by its numeric id. Both share the row selection and mapping `getTimeline` uses for events, so an event reads the same in every view. They cover the events only, which is all these two routes serve.

### Webhooks

- **New event.** `EventPayloads` gains `'pull_request.stacked': { issueId: string }`. `StacksService.create` and `add` publish one for each request they put in the stack, inside the transaction that does it. `unstack` publishes nothing.
- **Body.** A `pull_request.stacked` body carries `stack: { number, baseRef, size, position }` at the top level. The pull request object in every pull request event's body carries `stack`, which is null outside a stack. The keys follow Ghost's webhook body style, not GitHub's.
- **When the stack is read.** _(Builder-check call, as GitHub does.)_ A `stacked` delivery describes the stack as it was when the request joined, so the event payload carries it: `'pull_request.stacked': { issueId, stack: { number, baseRef, size, position } }`. After a create, every request's delivery shows the stack's full size. After an `add`, each new request's delivery shows the size once that `add` is done. The fanout builds this event's top-level `stack` from the payload. The pull request object's `stack` in other events is read at delivery, as the rest of that object already is.
- **Subscribing.** `pull_request.stacked` can be subscribed to like the other pull request events, and `docs/webhooks.md` lists it.

## Testing

- **Unit:** the mapping from each Ghost item to its GraphQL type and its REST shape, `itemTypes` and `since` filtering, and paging: `first`/`after`, `last`/`before`, `skip`, and the counts.
- **e2e:** a pull request carrying one item of every kind, read through `timelineItems` and through the REST timeline and events. The test checks the order, the types, the fields and the counts against the table above. It also covers:
  - a cross-reference from a private repository hidden from a reader who cannot see it
  - `stack` and `stackEntry` on a stacked request and on an unstacked one
  - `node(id:)` for a stack
  - `pull_request.stacked` delivered once per request on create and on add, and not on unstack, with `stack` in the body
- **Schema conformance:** every new type, field and enum value against GitHub's schema.
- **gh:** `gh pr view --json` fields that read the timeline, if any, and a `gh api graphql` query of `timelineItems`.

## Left to the builder

- File layout under `github/graphql` and `github/rest`, and where the item mapping lives (one pure mapping under `lib/github` that both layers use is likely).
- The exact field values for each GitHub type where Ghost's data leaves a choice, taken from GitHub's documentation.
- How cursors encode the order key.
- How the numeric stack id reaches the stack events. _(Builder-check call.)_ From now on, `added_to_stack` and `removed_from_stack` record the stack's numeric id in `details` beside its text id, and the migration fills it in for stacks that still exist. Events already recorded name the stack by its text id, which a dissolved stack no longer resolves; GitHub's `stackId` may then be null if its schema allows it.
