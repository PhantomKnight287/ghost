# Stacked pull requests, part 1: what `gh stack` needs

Issue: #335. This is the first of four stacked pull requests:

1. **This one.** Stacks, the Stacks REST API, `stack` on pull requests, `merge-async`, changing a base, and the GraphQL fields `gh stack` reads.
2. Requests stacked on a deleted branch are moved rather than closed (changes [0044](../../0044-deleting-a-branch-closes-its-pull-requests.md)).
3. GraphQL stack types and timeline items, and the webhooks: `stack` in bodies and `pull_request.stacked`.
4. The web app.

## Intent

GitHub shipped native stacked pull requests in October 2026: a stack object, a Stacks REST API, an asynchronous merge, and the `gh stack` CLI extension (`github/gh-stack`). Ghost speaks GitHub's API, so `gh stack` should work against Ghost unchanged. The first real user is #138, which will be built as a stack on Ghost.

Success for this part means `gh stack submit`, `sync`, `link`, `view`, `checkout`, `merge` and `unstack` run end to end against a Ghost repository with `GH_HOST` set to Ghost's API host.

## Goals

- Stacks are stored and enforced the way GitHub enforces them.
- The REST shapes, status codes and routes are the ones `gh stack` and GitHub's docs use.
- Merging a stack is atomic and bottom up, and the history it produces matches merging each request on its own from the bottom.

## Non-goals

- Merge queue, and auto-merge with `includeStack`. Ghost has neither.
- A server-side "Rebase stack". Authors use `gh stack rebase`.
- Cross-fork stacks. GitHub doesn't support them either.
- GraphQL stack types, webhooks, the web app, and moving requests when a branch is deleted. Those are parts 2 to 4.

## Anti-goals

- A stack merge that leaves the base half moved, or requests marked merged that aren't on the base.
- An API a GitHub client can't tell apart from GitHub's breaking `gh stack`. When we're unsure of a shape, `gh stack`'s own client (`internal/github/github.go`, `merge_async.go`) decides.

## Constraints

- [Code standards](../../code-standards.md). In particular, the GitHub REST layer under `apps/api/src/github/rest` only translates ([0040](../../0040-github-compatibility-is-a-translation-layer.md)). Domain rules live in services and fail with `DomainError`s.
- Every write to the base repository goes through `commitPush` ([0005](../../0005-single-commit-point.md)), and the existing merge already does. A stack merge moves the base branch through **one** `commitPush`.
- Events go through the outbox ([0029](../../0029-events-go-through-an-outbox.md)).
- Columns are snake_case ([0030](../../0030-columns-are-snake-case.md)). The next migration is `0093`.

## What `gh stack` calls (read from its source)

REST:

- `GET /repos/{o}/{r}/stacks?per_page&page`, and `?pull_request={n}`.
- `POST /stacks`, `GET /stacks/{number}`, `POST /stacks/{number}/add`, `POST /stacks/{number}/unstack`.
- `PATCH /repos/{o}/{r}/pulls/{n}` with `{ base }`.
- `PUT /repos/{o}/{r}/pulls/{n}/merge-async` with `{ merge_method?, merge_action }`, then `GET …/merge-async/{uuid}`.

GraphQL: `createPullRequest`, `markPullRequestReadyForReview` and `disablePullRequestAutoMerge` (only called when `autoMergeRequest` is set, which it never is on Ghost).

The fields it reads that Ghost lacks today:

- `PullRequest.mergeQueueEntry`
- `Repository.mergeQueue(branch:)`
- `Repository.viewerDefaultMergeMethod`
- `Ref.rules(first:) { nodes { type } }`

It treats a 404 on `GET /stacks` or `merge-async` as "stacks unavailable". It also refuses to change the base of a stacked request itself ("Stack API owns base relationships"), so Ghost must refuse that too.

## Approaches considered for `merge-async`

- **A. A merge row plus an in-process background task. Chosen.** The route stores a merge request row and answers 202 `pending`. The merge then runs in the API process, the same way `PullRefsService.syncInBackground` does. Because the merge commits through one `commitPush` and one transaction, a restart leaves it fully done or not done at all. At startup, each `pending` row is settled from the requests' state.
- **B. A durable worker queue claimed like the outbox.** It survives restarts and could retry. But a failed merge must not be retried blindly, so this adds machinery without adding safety.
- **C. Merge inside the request and answer 202 with the final status.** It holds the request open for a tall stack, `pending` never appears, and it bends GitHub's contract.

The stack itself has only one fitting shape: rows of its own. A stack derived from base and head chains can't carry GitHub's stable stack `number`, or `unstack`.

## Design

### Data (migration 0093)

- **`pull_request_stack`**: `id` uuid, `numeric_id` (the GitHub `id`, the same pattern as reviews' `numeric_id`), `repository_id`, `number` (per repository, from a counter on the repository row, never reused), `base_ref`, `created_at`, `created_by`. `node_id` is encoded the same way as other REST node ids.
- **`pull_request_stack_entry`**: `stack_id`, `pull_request_id` (unique, since a request is in at most one stack), `position` (1 is closest to the base). Unique on `(stack_id, position)`.
- **`pull_request_merge_request`**: `id` uuid (the `uuid` the API returns), `pull_request_id` (the request named in the URL), `stack_id` (nullable), `requester_id`, `status` (`pending|merged|failed`), `merge_method`, `merge_action`, `expected_head_sha`, `sha` (once merged), `message`, `created_at`, `updated_at`. A row is served for 24 hours after `updated_at`, then answers 404. Expired rows are pruned whenever a new merge request is stored.
- Two new `issue_event` types, `added_to_stack` and `removed_from_stack`, with `stack_id` and `stack_number` in `details`. Part 3 exposes them in GraphQL. A third, `base_ref_changed`, records `from` and `to`.

`open` on a stack is computed: true while any entry is not merged. A stack whose entries have all merged is complete. It can't be extended, and the CLI starts a new one.

### Stack rules (a `StacksService` under `resources/pull-requests`)

**Create** (`POST /stacks`, `pull_requests` from bottom to top) is 422 unless all of these hold:

- At least 2 requests, no duplicates.
- Every number is an open pull request in this repository.
- Each head is in the same repository.
- None is already in a stack.
- Each request's base is the previous request's head.

The bottom request's base becomes the stack's `base_ref`. Drafts are allowed. A 404 means the repository can't be read. The caller needs write access to the repository; a GitHub App needs `pull_requests: write`.

**Add** (`POST /stacks/{n}/add`) is 422 unless:

- The stack is open.
- The first new request's base is the current top's head.
- The same chain rules hold for the rest.

The stack row is taken with `FOR UPDATE NOWAIT`, and a lock it can't get answers 409. Create, unstack and merge take the same lock.

**Unstack** removes every entry that isn't merged and isn't part of a pending merge request. The rest keep their positions. It answers 200 with the stack when entries remain, or 204 when none remain and the stack row is deleted. It answers 422 when nothing could be removed because every entry is merged or merging.

Every entry added or removed records `added_to_stack` or `removed_from_stack` on that request's timeline.

**Closing** a request in a stack leaves it in the stack, and the stack item shows `state: closed`. A merge across a closed request is refused. Reopening is allowed as usual.

**Changing a base** (`PATCH /pulls/{n}` with `base`, and the same field in Ghost's own update) is refused with 422 when:

- The request is in a stack.
- The request isn't open.
- The branch doesn't exist in the base repository.
- The branch equals the head.
- An open request already compares the same head and base.

On success it records `base_ref_changed` and fires `pull_request.edited`, which gains `changes` in #138. It also re-syncs the request's pull refs, so its diff, commits, mergeability and threads are recomputed the same way they are after a push.

### `stack` on the pull request

`GET /pulls/{n}` and `GET /pulls` carry `stack: { id, number, size, position, base: { ref, sha } } | null`, where `base.sha` is the current tip of the stack's base branch. On the list, it's one query for the page, not one per request.

### Stack REST shapes

These follow GitHub's schemas exactly:

- **"Pull Request Stack"**: `id`, `number`, `node_id`, `url`, `base { ref }`, `open`, `created_at`, and `pull_requests[]`.
- **Each entry**: `id`, `number`, `url`, `head` and `base` `{ ref, sha, repo { id, url, name } }`, `node_id`, `title`, `state`, `merged_at`, `draft`, `html_url` and `user`.
- **"Minimal" on the list**: the same top level, with entries cut down to `number`, `state`, `draft`, `merged_at` and `head { ref, sha }`.

Lists page with `per_page` (at most 100) and `page`, plus `Link` headers like the other list routes.

### Merging (`PUT /pulls/{n}/merge-async`)

**Synchronous checks, before anything is stored:**

- `merge_action: merge_queue` → 422.
- The request already merged → 200 `{ status: "merged", details: { message, sha } }`.
- The request isn't open, or a request in its group is a draft, closed or unmergeable → 400.
- `sha` given and not the request's head → 409, as the legacy merge does.
- A pending merge request already exists on the request or its stack → 409.

Otherwise a row is stored and the route answers 202 `{ status: "pending", details: { message, uuid, merge_method, merge_action, expected_head_sha, bypass_rules } }`. Polling answers 200 with the row's current status and details.

**The group** is the request plus every unmerged entry below it in its stack. A request that isn't in a stack is a group of one, so `merge-async` works on any request, as on GitHub.

**The background merge.** It builds the merge commits one after another in the base cache:

- The bottom request merges onto the stack base's tip.
- Each next request is applied onto the previous result as if it had been retargeted to the stack base. Its change is the range from the head of the entry directly below it, even when that entry is merged, to its own head. Taking the range from the lowest unmerged entry instead would replay a request that was folded into the one below it.
- Merge, squash and rebase each produce what they would have if every request had been merged on its own from the bottom up.

Rulesets are judged for every request against the stack base, with the same `judgeMerge` the single merge uses. One refusal fails the whole group and records the refusal on the row.

The base branch then moves **once**, from its old tip to the last commit, through one `commitPush`. Inside that transaction:

- Every request row is locked, in position order.
- Each one is checked to be still open, not a draft, and on the head the merge was built from.
- Each one is marked merged, with its own merge commit, and closed with a `merged` event.

Each merged request above the bottom of the group also gets `closed_base_sha` set to the head of the request below it. A merged request is read from `mergeBase(mergeCommit^1, head)` ([0027](../../0027-squash-and-rebase-carry-the-head-along.md)). After a squash or rebase, that parent is a copy of the lower request and doesn't contain its head, so without this every upper request would show the whole stack's diff, and its threads would sit against the wrong range. Readers already prefer `closed_base_sha` (`pull-requests.service.ts`, the range readers). Decision 0045 widens 0043's meaning of the column from "closed without Ghost merging it" to "the base this request's range is read from once it stops being open". _(Builder-check call.)_

The lowest unmerged request left above the group is then retargeted to the stack base (`base_ref_changed`, Ghost as the actor).

**Merges that happen outside `merge-async`.** A request can also end up merged by a push that brings its head into its base, or by a close whose base already holds the head (0043, 0044). Ghost Sync does both all the time. These go through `closePullRequest`, and the rule lives there so every route follows it:

- When the merged request is the lowest unmerged entry of its stack and its base is the stack base, the next unmerged entry is retargeted to the stack base, the same way as after `merge-async`.
- An entry merged into anything else, such as folded into the request below by a push to that request's branch, stays in the stack as merged and retargets nothing. The request above it still targets a branch that exists.

`merge-async`'s group skips merged entries, and `unstack` keeps positions as they are, gaps included. _(Builder-check call.)_ After the commit, the follow-up the single merge runs (closing referenced issues, `afterPush`, syncing pull refs) runs for each merged request.

**Ownership and settlement.** Several API instances can run at once (the outbox already assumes this, `outbox.service.ts`). The instance running a merge therefore holds a Postgres session advisory lock keyed on the merge request id for the whole merge, on a connection it holds open until it finishes. A `pending` row is settled only by whoever can take that lock, which means its owner is gone. Settlement happens at each instance's startup and whenever a poll reads a `pending` row. A settled row becomes `merged`, with the request's merge commit, if its request is merged, and `failed` with "The merge was interrupted; try again." otherwise. A rolling deploy therefore never fails a merge another instance is still running. _(Builder-check call.)_

The existing single merge is refactored so the per-request steps (building the commit, judging, recording) are shared by both paths. Its behaviour for a request that isn't stacked doesn't change.

**Legacy paths.** `PUT /pulls/{n}/merge` and GraphQL `mergePullRequest` refuse a stacked request with 405 and a message pointing at `merge-async`. Ghost's own merge route, which the web app uses, merges a stacked request's group through the same service and waits for the result, so the web app keeps working until part 4.

### GraphQL fields `gh stack` reads

- `PullRequest.mergeQueueEntry` is always `null`.
- `Repository.mergeQueue(branch:)` is always `null`.
- `Repository.viewerDefaultMergeMethod` returns the first allowed method, in GitHub's order (MERGE, SQUASH, REBASE).
- `Ref.rules(first:, after:)` is a connection of the active ruleset rules that apply to that ref, with `type` and the fields `RepositoryRule` already has.

Each one is checked against the schema conformance spec.

### Decision record

`docs/0045-stacks-are-rows-and-merge-as-one-push.md` records: the stack model, merging bottom up as one push, `closed_base_sha` on merged upper requests (amending 0043), retargeting from `closePullRequest` whatever the route, refusing base changes on stacked requests, merge ownership by advisory lock and settling orphaned merges, and the legacy merge refusal.

## Testing

- **Unit:** the stack rules, the merge commit sequence for each method (merge, squash and rebase across two and three requests, compared with merging each request individually), and the startup settlement.
- **e2e** (under `apps/api/test`): the full Stacks REST cycle, `stack` on pulls, base changes (including the stacked refusal), `merge-async` (accepted, polled to merged, refused by a ruleset, raced by a push to a head, a 409 duplicate, `merge_queue` refused, already merged), and legacy merge refusal.
- **GitHub compatibility:** captures for every new route in `gh-capture.spec.ts` and `openapi.spec.ts`, and the four GraphQL fields in schema conformance.
- **End to end with the real CLI:** a script under `scripts/` runs `gh stack` against a local Ghost (submit three branches, view, merge two, unstack). Its run is pasted in the pull request.

## Left to the builder

- File and module layout inside `resources/pull-requests`, and how the shared merge steps are factored.
- The exact 422 messages, worded the way GitHub words them when its docs show one.
- How the background task is started and logged, following `syncInBackground`.
