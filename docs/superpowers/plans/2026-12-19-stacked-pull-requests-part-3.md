# Stacked pull requests, part 3: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve GitHub's timeline, in GraphQL `timelineItems` and REST (`/issues/{n}/timeline`, `/issues/{n}/events`, `/issues/events/{id}`, `/issues/events`), with the stack events in it. Also add GraphQL `PullRequest.stack`/`stackEntry`, and Ghost's `pull_request.stacked` webhook with `stack` in pull request bodies.

**Architecture:** `IssuesService.getTimeline` stays the one definition of a timeline. A pure module under `lib/github` names each item's GitHub kind and pages a timeline in memory. The GraphQL resolvers and the REST service translate the items it returns. Issue events gain a numeric id (migration 0095) for REST ids and node ids. Stacking publishes an outbox event that carries the stack as it was then.

**Tech Stack:** NestJS, `@nestjs/graphql` code-first (`github.schema.gql` is generated), Drizzle/Postgres (`packages/db`), the `@ghost/webhooks` package, and vitest (`apps/api`: `bun run test`, `bun run test:e2e`).

**Spec:** `docs/superpowers/specs/2026-12-19-stacked-pull-requests-part-3-design.md`. Read it first, including the mapping table and the builder-check calls.

## Global constraints

- `docs/code-standards.md`:
  - No `to<Format>` reshaping helpers. Name functions for what they answer.
  - Each comment and each string is one line.
  - Comments say why.
  - Pure functions under `lib/`, and only `@Injectable()` classes under `services/`.
- The GitHub layer (`src/github/**`) only translates ([0040](../../0040-github-compatibility-is-a-translation-layer.md)). It reads the timeline through `IssuesService`, never with its own query.
- GraphQL type, field, enum and argument names are copied from GitHub's live schema. `schema-conformance.spec.ts` checks them against `@octokit/graphql-schema`, which predates stacks. Add each stack type, field and enum value that package lacks to `NEWER_THAN_PACKAGE`, copied from GitHub's live introspection (the spec lists them).
- Node ids use `lib/github/node-id.ts`. New prefixes are GitHub's, where the spec shows them: `ATSE`, `RFSE`, `BRDE`, `ABCSE`. For the other event types, take GitHub's prefix from a node id on github.com.
- Every new REST route goes in `openapi.spec.ts` and the gh capture (`gh-capture.spec.ts`), like its neighbours.
- The migration is `packages/db/drizzle/0095_issue_event_numeric_id.sql`. Generate it with `bun run db:generate`, then rename it and its journal tag.
- Regenerate `apps/api/openapi.json` (`bun run openapi`), `github.schema.gql` (the app writes it on start in development; see how the last GraphQL change updated it) and `apps/web/src/lib/api/v1.d.ts` (`bun run generate` in `apps/web`), and commit them.
- If git commit or tag signing is configured locally, run the tests with `GIT_CONFIG_COUNT=2 GIT_CONFIG_KEY_0=tag.gpgSign GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=commit.gpgSign GIT_CONFIG_VALUE_1=false`. The e2e suites need `TEST_DATABASE_URL`, `TEST_S3_ENDPOINT` and `TEST_REDIS_URL` on a throwaway database. Run the full e2e suite with `--maxWorkers=3`.
- Commit after each task. End each message with:

  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01Y8Lae9tzXFzYoiCUa2omGS
  ```

## Review focus

1. **A cursor from one page is still valid after a new comment lands.** `after` keeps its place, and the new item appears on a later page. Test: Task 2, `pageTimeline` › "an after cursor survives an item inserted before it".
2. **A `last`/`before` query** (gh reads some connections from the end) returns the newest items, oldest first. Test: Task 2, `pageTimeline` › "last without before answers the newest items in order".
3. **An `itemTypes` value Ghost never produces**, such as `MENTIONED_EVENT`, gives an empty page, not a schema error. Test: Task 3 e2e.
4. **A committed event whose commit was force-pushed away** still answers its sha and message, with null for the rest. Test: Task 4 e2e.
5. **A closed event whose closer is in a private repository**, for a reader who can't see it, keeps the event and answers `closer: null` and REST `source: null`. Test: Task 1 unit test on `getTimeline`, plus the Task 3 e2e.

---

### Task 1: The timeline items carry what GitHub's views need, and issue events get numeric ids

**Files:**

- Modify:
  - `packages/db/src/schema/issues.ts`: `issueEvent.numericId`, an identity column, unique, following `pullRequestReview.numericId`.
  - `apps/api/src/resources/issues/issues.service.ts`: `getTimeline`, and two new reads.
  - `apps/api/src/resources/pull-requests/stacks.service.ts`: `enter` and `unstack` write `stackNumericId` into the stack events' `details`.
- Generate: `packages/db/drizzle/0095_issue_event_numeric_id.sql`. After the generated `ALTER TABLE … ADD COLUMN numeric_id … GENERATED … AS IDENTITY`, append:

  ```sql
  UPDATE "issue_event" e SET "details" = e."details" || jsonb_build_object('stackNumericId', s."numeric_id") FROM "pull_request_stack" s WHERE e."type" IN ('added_to_stack', 'removed_from_stack') AND e."details"->>'stackId' = s."id";
  ```
- Test: `apps/api/src/resources/issues/issues.timeline.integration.spec.ts` (new). Copy the setup from an existing `*.integration.spec.ts` that seeds a repository, such as `src/services/issues/issue-references.integration.spec.ts`.

**Interfaces (produces):**

- Every `getTimeline` event item gains:
  - `numericId: number`
  - `actorId: string | null`
  - `sourceIssueId: string | null`
  - `sourceReadable: boolean`, false when the requester cannot read the source repository
  - `details` as stored, including `stackNumericId?: number`
- Comments, reviews and references gain `numericId` and the author's id where they lack them. The existing fields stay, so the web app is untouched.
- New reads:

  ```ts
  /** The repository's issue events, newest first, only on issues the requester can read; the same item shape as getTimeline's events. */
  listRepositoryEvents(p: { username: string; repo: string; requesterId?: string; page: number; perPage: number }): Promise<{ events: TimelineEvent[]; issueNumbers: Map<string, number> }>
  /** One issue event by its numeric id; NotFoundError when it is gone or on an issue the requester cannot read. */
  getEvent(p: { username: string; repo: string; requesterId?: string; numericId: number }): Promise<{ event: TimelineEvent; issueNumber: number }>
  /** The commits a page of timeline `committed` items names, read from git once; a sha the repository no longer has is absent. */
  timelineCommits(p: IssueRef & { shas: string[] }): Promise<Map<string, Commit>>
  ```

  `TimelineEvent` is the exported type of a `getTimeline` event item. `Commit` is the type of `lib/git/commits/list-commits.ts`. `timelineCommits` reads the shas with one `git log --no-walk`, on the base repository directory `IssuesService` already opens for a pull request.
- Factor the event row's select and joins into one private builder that `getTimeline`, `listRepositoryEvents` and `getEvent` all use.

- [ ] **Step 1: Write the failing tests.**
  - "gives each event its numeric id and its actor's id"
  - "marks a closed event's source unreadable for a reader without access": a request in a private repository closes an issue in a public one. An anonymous `getTimeline` gives `sourceReadable: false`; the owner's gives `true`.
  - "records the stack's numeric id on stack events": `StacksService.create` gives `details.stackNumericId` equal to the stack's `numericId`.
  - "lists the repository's events newest first, leaving out issues the reader cannot read"
  - "reads one event by its numeric id, and 404s an unknown one"
  - "reads a page's commits once, leaving out a sha the repository no longer has"
- [ ] **Step 2: Run them.** Run `bunx vitest run src/resources/issues/issues.timeline.integration.spec.ts` with the TEST_* environment set. Expected: FAIL.
- [ ] **Step 3: Implement** the column, the migration, the `getTimeline` fields, the three reads and the `stackNumericId` writes.
- [ ] **Step 4: Run them**, plus `bun run check-types` in `packages/db` and `apps/api`, and `bun run test:e2e test/github-stacks.e2e-spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat: timeline items carry ids and readable sources, and issue events get numeric ids`.

### Task 2: GitHub's timeline kinds and paging (pure)

**Files:**

- Create:
  - `apps/api/src/lib/github/timeline.ts`
  - `apps/api/src/lib/github/timeline.spec.ts`

**Interfaces (produces):**

```ts
/** GitHub's name for each kind of Ghost timeline item; null for a kind GitHub's timeline has no type for (opened, edited, rules_bypassed). */
export type TimelineKind = {
  typename: string;
  itemType: string;
  restEvent: string;
  onIssues: boolean;
  isEvent: boolean;
};
export function timelineKind(item: {
  kind: "comment" | "review" | "reference" | "event";
  type?: string;
}): TimelineKind | null;
export type TimelinePageArgs = {
  first?: number;
  after?: string;
  last?: number;
  before?: string;
  skip?: number;
  since?: Date;
  itemTypes?: string[];
};
/** Pages GitHub's way: since and itemTypes filter, after/before cut by cursor, skip drops from the front, first/last take; cursors encode `createdAt|id`. */
export function pageTimeline<T extends { id: string; createdAt: string }>(
  items: T[],
  kindOf: (item: T) => TimelineKind | null,
  args: TimelinePageArgs,
): {
  nodes: T[];
  cursors: string[];
  pageInfo: {
    hasNextPage: boolean;
    hasPreviousPage: boolean;
    startCursor: string | null;
    endCursor: string | null;
  };
  totalCount: number;
  filteredCount: number;
  pageCount: number;
};
```

- The kind table is the spec's mapping table. `onIssues` is false for the kinds `IssueTimelineItems` lacks (commits, reviews, head and base ref events, stack events, review requests, merged, ready-for-review and draft). `isEvent` is false for comments, reviews, commits and references; REST `/events` lists only events.
- `totalCount` counts items that have a kind, before `since` and `itemTypes`; `filteredCount` counts after them.
- Page size: the default and the cap Ghost's other GraphQL connections use (see `src/github/graphql/connection.ts`). Wherever both `first` and `last` are absent, use the default.

- [ ] **Step 1: Write the failing tests** in `timeline.spec.ts`:
  - "maps every kind in the spec's table, and none for opened, edited and rules_bypassed"
  - "filters by itemTypes and since, counting before and after"
  - "pages forward with first and after"
  - "an after cursor survives an item inserted before it" (Review focus 1)
  - "last without before answers the newest items in order" (Review focus 2)
  - "skip drops from the front of the filtered list"
  - "answers an empty page for an itemTypes value no item has" (Review focus 3)
- [ ] **Step 2: Run them.** Run `bunx vitest run src/lib/github/timeline.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: GitHub's timeline kinds and paging`.

### Task 3: GraphQL `timelineItems` on `Issue` and `PullRequest`

**Files:**

- Create:
  - `apps/api/src/github/graphql/types/timeline.type.ts`: both unions, both `itemTypes` enums, both connections, and the event object types.
  - `apps/api/src/github/graphql/resolvers/timeline/timeline.resolver.ts`, with field resolvers for the event types (actor, pullRequest, closer, source, commit).
  - `apps/api/src/github/graphql/resolvers/timeline/timeline-nodes.service.ts`, for loading the timeline and its nodes.
- Modify:
  - `issue.resolver.ts` and `pull-request.resolver.ts`: the `timelineItems` field.
  - `lib/github/node-id.ts`: the event prefixes.
  - `schema-conformance.spec.ts`: `NEWER_THAN_PACKAGE`.
- Test: `apps/api/test/github-timeline.e2e-spec.ts` (new). Use the setup of `github-graphql.e2e-spec.ts`.

**Interfaces:**

- Consumes `IssuesService.getTimeline` and the Task 1 fields, plus `timelineKind` and `pageTimeline` from Task 2.
- Produces the GraphQL types `PullRequestTimelineItems`, `IssueTimelineItems`, `PullRequestTimelineItemsConnection`, `IssueTimelineItemsConnection`, `PullRequestTimelineItemsItemType` and `IssueTimelineItemsItemType`, and one object type per member.

How the types are declared:

- Declare every member of both unions, with the values from GitHub's schema: 82 members for pull requests and 51 for issues. A member Ghost never produces implements `Node` with only `id`, unless the conformance test requires more of it.
- Reuse the existing types for `IssueComment`, `PullRequestReview` and `PullRequestCommit`. The events Ghost produces get every field GitHub's schema declares for them.
- `ClosedEvent.closer` is null when `sourceReadable` is false. A `ReviewRequestedEvent` whose team the reader cannot see answers `requestedReviewer: null`.
- `PullRequestCommit.commit` resolves through the existing `Commit` node, so git is read only when a query asks for it.

- [ ] **Step 1: Write the failing tests** in `github-timeline.e2e-spec.ts`. The fixture is a stacked pull request carrying one of each producible item:
  - a comment
  - a commit, then a force push
  - a label added and removed
  - an assignee
  - a rename
  - a review request and a review
  - a cross-reference from another issue
  - a closed and a reopened event
  - a stack added, and a stack removed
  - a base change through PATCH
  - a base deletion retarget (as in `stack-base-deletion.e2e-spec.ts`)
  - a merge

  It also needs an issue closed by a request in a private repository.

  Tests:
  - "lists every item in order with GitHub's typenames": `timelineItems(first: 100) { totalCount filteredCount pageCount nodes { __typename … } }` matches the expected sequence of `__typename`s, and the `opened` event is absent.
  - "answers the stack events with GitHub's fields": `AddedToStackEvent` has `stackNumber` equal to the stack's number and `stackId` equal to the REST stack `id` (a string); `AutomaticBaseChangeSucceededEvent` has `oldBase` and `newBase`; `BaseRefDeletedEvent` has `baseRefName`.
  - "filters with itemTypes and pages with after": `itemTypes: [ADDED_TO_STACK_EVENT]` gives `filteredCount: 1`, and paging two at a time visits every item once.
  - "answers an empty page for MENTIONED_EVENT"
  - "answers the issue timeline with IssueTimelineItems only"
  - "hides a private closer": `ClosedEvent.closer` is null for an anonymous reader and set for the owner.
- [ ] **Step 2: Run them.** Run `bun run test:e2e test/github-timeline.e2e-spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, regenerate `github.schema.gql`, and update `NEWER_THAN_PACKAGE`.
- [ ] **Step 4: Run them**, plus `bunx vitest run src/github/graphql` and `bun run test:e2e test/github-graphql.e2e-spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(graphql): timelineItems on issues and pull requests`.

### Task 4: The REST timeline and events

**Files:**

- Create:
  - `apps/api/src/github/rest/issues/timeline.controller.ts`
  - `apps/api/src/github/rest/issues/timeline.service.ts`
  - `apps/api/src/github/rest/issues/dto/timeline.dto.ts`
- Modify:
  - `issues.module.ts`
  - `openapi.spec.ts`
  - the gh capture
  - `apps/docs/content/docs/github-cli/index.mdx`: list the routes.
- Test: `apps/api/test/github-timeline.e2e-spec.ts` (the same file, a new `describe`).

**Interfaces:** consumes Task 1's `getTimeline`, `listRepositoryEvents`, `getEvent` and `timelineCommits`, and Task 2's `timelineKind`.

| Route                                            | Paging                                           |
| ------------------------------------------------ | ------------------------------------------------ |
| `GET repos/:owner/:repo/issues/:number/timeline` | `per_page` ≤ 100, default 30, `page`, `Link`     |
| `GET repos/:owner/:repo/issues/:number/events`   | the same; events only (`isEvent`)                |
| `GET repos/:owner/:repo/issues/events/:event_id` | one event, with `issue`                          |
| `GET repos/:owner/:repo/issues/events`           | the same paging, newest first, each with `issue` |

Shapes follow GitHub's REST reference for each event:

- `commented`: the issue comment shape plus `event`.
- `reviewed`: the review shape plus `event`.
- `committed`: `sha`, `node_id`, `url`, `html_url`, `author`/`committer` `{ name, email, date }`, `tree`, `message`, `parents` and `verification`, from `timelineCommits` for the page. A commit that no longer exists answers what the row stores and null for the rest.
- `cross-referenced`: `actor`, `created_at`, `updated_at` and `source: { type: 'issue', issue }`.
- Every other event: `id`, `node_id`, `url`, `actor`, `event`, `commit_id`, `commit_url`, `created_at` and `performed_via_github_app: null`, plus its kind's fields. `closed` carries the closing commit or request as `commit_id`, or null when `sourceReadable` is false.

- [ ] **Step 1: Write the failing tests:**
  - "serves the timeline in GitHub's shapes": against the Task 3 fixture, the `event` values match GitHub's order, and the stack events carry only the generic keys: `['actor','commit_id','commit_url','created_at','event','id','node_id','performed_via_github_app','url']`.
  - "serves a committed item with its git fields, and a force-pushed one without" (Review focus 4)
  - "lists only events on /events, and resolves each one's url": every `url` answers 200 at `/issues/events/{id}`.
  - "lists the repository's events newest first with their issue"
  - "pages with per_page and Link"
  - "hides a private closer's commit_id" (Review focus 5)
- [ ] **Step 2: Run them.** Expected: FAIL (404s).
- [ ] **Step 3: Implement**, and add the routes to `openapi.spec.ts`, the gh capture and the docs page.
- [ ] **Step 4: Run them**, plus `bunx vitest run src/github/openapi.spec.ts` and the gh capture spec. Expected: PASS.
- [ ] **Step 5: Commit** with `feat: the GitHub REST timeline and issue events`.

### Task 5: `PullRequest.stack` and `stackEntry` in GraphQL

**Files:**

- Create: `apps/api/src/github/graphql/types/pull-request-stack.type.ts` (`PullRequestStack`, `PullRequestStackEntry`, `PullRequestStackEntryConnection`)
- Modify:
  - `pull-request.resolver.ts`
  - `pull-request-nodes.service.ts`
  - `viewer.service.ts` (`node(id:)` for `PullRequestStack`)
  - `NEWER_THAN_PACKAGE`
- Test: `apps/api/test/github-timeline.e2e-spec.ts` (a new `describe`)

**Interfaces:**

- Consumes `StacksService.stackOf` (batched, as REST uses it) and `StacksService.get`.
- `PullRequestStack.id` is `encodeNodeId('PullRequestStack', stack.id)`, which is what REST already emits.
- `PullRequestStackEntry.id` encodes the entry's pull request and stack. Add a `PullRequestStackEntry` prefix taken from GitHub.

- [ ] **Step 1: Write the failing tests:**
  - "answers stack and stackEntry on a stacked request": `stack { number baseRefName size entries(first: 10) { nodes { position pullRequest { number } } } }` and `stackEntry { position stack { number } }` match the REST stack.
  - "answers null for an unstacked request"
  - "resolves a stack through node(id:)": the REST stack's `node_id` resolves to the same number.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement**, and regenerate `github.schema.gql`.
- [ ] **Step 4: Run them**, plus the schema conformance spec. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(graphql): stack and stackEntry on pull requests`.

### Task 6: The `pull_request.stacked` webhook, and `stack` in pull request bodies

**Files:**

- Modify:
  - `packages/webhooks/src/index.ts`: `"pull_request.stacked": { label: "A pull request joins a stack", permission: "pull_requests" }`
  - `apps/api/src/lib/events/events.ts`: `'pull_request.stacked': { issueId: string; stack: { number: number; baseRef: string; size: number; position: number } }`
  - `apps/api/src/resources/pull-requests/stacks.service.ts`: `create` and `add` publish once for each request they add, inside their transaction. The `size` is the stack's size once that call is done.
  - `apps/api/src/lib/webhooks/webhooks.ts`: `WebhookThread.stack`, and `WebhookBody.stack`
  - `apps/api/src/services/webhooks/webhook-fanout.service.ts`:
    - `threadOf` reads the pull request's current stack, and `bodyOf` puts it on `pullRequest.stack` (null outside a stack).
    - The `pull_request.stacked` case sets the top-level `stack` from the event payload.
  - `apps/api/src/lib/webhooks/formats/message.ts`: a `pull_request.stacked` line, for example `added ${about} to stack #${stack.number}`.
  - `apps/api/src/services/notifications/notifier.service.ts`: leave it out, as GitHub sends no notification for it. Check that the type compiles.
  - `docs/webhooks.md`: the event and the `stack` fields.
- Test: `apps/api/test/webhook-events.e2e-spec.ts` (add cases in its existing style)

- [ ] **Step 1: Write the failing tests:**
  - "delivers pull_request.stacked once for each request on create and on add, and nothing on unstack": a stack of two, created, gives two deliveries with positions 1 and 2 and `size: 2`. An `add` gives one delivery with `size: 3, position: 3`. An `unstack` adds no deliveries.
  - "carries the stack as it was when the request joined": create a stack, then unstack before fanout runs (hold the outbox drain, as that file already does for ordering). The `stacked` body still carries the top-level `stack`, while `pullRequest.stack` is null.
  - "puts stack on the pull request in other pull request events": a stacked request's `pull_request.edited` body has `pullRequest.stack.number`; an unstacked one has `pullRequest.stack: null`.
  - In `src/lib/webhooks/formats/formats.spec.ts`: the chat line for `pull_request.stacked`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Then rebuild `packages/webhooks`, regenerate `openapi.json` and `v1.d.ts`, and update the docs.
- [ ] **Step 4: Run them**, plus `bun run test` in `packages/webhooks` and `bunx vitest run src/lib/webhooks src/services/webhooks`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat: the pull_request.stacked webhook, and stack on pull requests in webhook bodies`.

### Task 7: The decision record and the full suites

**Files:**

- Create: `docs/0046-the-github-timeline-translates-ghosts-own.md`, in 0045's format (Status, Decision, Why, Consequences). It covers:
  - one timeline definition, translated
  - paging in memory, and when to move to SQL paging
  - which Ghost items have no GitHub type, and which GitHub types Ghost never produces
  - private sources answering null
  - `stacked` carrying the stack as it was when the request joined
- Modify:
  - `docs/README.md`: list 0046
  - `docs/0045-…`: the consequence that names later parts now names only part 4

- [ ] **Step 1: Write 0046 and the README line.**
- [ ] **Step 2: Run everything:**
  - `bun run check-types && bun run lint && bun run test` in `apps/api`
  - `bun run test:e2e --maxWorkers=3` in `apps/api`, on a fresh database
  - `bun run test && bun run check-types` in `apps/web`
  - `bunx biome format .` at the root

  Expected: PASS, except for failures that `main` also shows on the same machine. Record those in the PR description.
- [ ] **Step 3: Commit** with `docs: decision 0046, the GitHub timeline translates Ghost's own`.
