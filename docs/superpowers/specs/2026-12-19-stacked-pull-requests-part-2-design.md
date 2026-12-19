# Stacked pull requests, part 2: a deleted stack base moves the stack, and stacks number like issues

Issue: #335. Part 2 of four (see [part 1](2026-12-15-stacked-pull-requests-design.md)). It changes [0044](../../0044-deleting-a-branch-closes-its-pull-requests.md) and [0045](../../0045-stacks-are-rows-and-merge-as-one-push.md).

## Intent

Ghost does whatever GitHub does. Part 1 left two differences: deleting a stack's base branch closes the stack's bottom request on Ghost but moves the stack on GitHub, and Ghost numbers stacks on a counter of their own while GitHub takes stack numbers from the issue sequence.

## What GitHub does (observed 2026-12-19)

Observed on a private repository on github.com, each branch deleted by its own push (or `DELETE /git/refs` where noted), API version `2026-03-10`.

| Deleted branch                                                 | GitHub                                                                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A stack's base: a plain branch, even one cut from `dev`        | The bottom request is retargeted to the **default branch**, the stack's `base.ref` becomes the default branch, the requests above are untouched |
| A stack's base that is the head of a merged request into `dev` | The same: the default branch, not `dev`                                                                                                         |
| A stack's base that is the head of an open request             | That request closes (`head_ref_deleted`); the stack moves to the default branch as above                                                        |
| The head of an unmerged stack entry, bottom or middle          | It closes (`closed`, `head_ref_deleted`); the entry above closes (`base_ref_deleted`, `closed`); both stay in the stack                         |
| The head of a merged request in no stack, by push or by API    | Requests based on it close (`base_ref_deleted`, `closed`); the 2020 retargeting did not happen                                                  |
| The head of a stack's bottom merged by a plain `git push`      | GitHub had not advanced the stack on that merge, so the entry above closes                                                                      |

The retargeted request's timeline gets `base_ref_deleted` then `automatic_base_change_succeeded`. Both carry the pusher as `actor` and `commit_id: null`. Every request closed for a deleted base gets `base_ref_deleted` before `closed`.

Stacks take numbers from the issue and pull request sequence: with requests #1 and #2, the first stack is #3, and `GET /issues/3` and `GET /pulls/3` answer 404.

## Goals

- A push that deletes a stack's base retargets the open requests stacked on it to the default branch, and the stack's base with them, as GitHub does.
- Every request closed because its base was deleted records `base_ref_deleted`, as GitHub does.
- A new stack takes the next issue number.

## Non-goals

- GitHub's 2020 rule (retarget onto the merged request's base) for requests in no stack: GitHub did not apply it by push or by API.
- Moving requests above a deleted unmerged entry: GitHub closes them, and so does Ghost already.
- Advancing a stack on a merge by plain push: Ghost already does (0045) and keeps doing it, because Ghost Sync mirrors merges GitHub made through its own merge, which advance the stack there.
- Deleting a branch through the API while an open request compares it stays refused (0044).
- Renumbering existing stacks. They keep their numbers, which may equal an issue's.
- GraphQL timeline items and webhooks for the new events: part 3.

## Anti-goals

- A retarget onto the default branch that leaves the stack's `base_ref` on the deleted branch, or the request's pull refs on the old range.
- A request left open on a deleted base.
- A stack number equal to an issue or pull request number opened after this ships.

## Constraints

- [Code standards](../../code-standards.md); the GitHub layer only translates ([0040](../../0040-github-compatibility-is-a-translation-layer.md)).
- Lock order is the one 0045 and `closePullRequest` use: base-branch locks, then the stack row, then the issue, then the request.
- Events go through the outbox ([0029](../../0029-events-go-through-an-outbox.md)); the retarget publishes `issue.edited` as `advanceStack` does.
- The next migration is `0094`.

## Approaches

1. **Retarget in `recordDeletions`, before the close (chosen).** Each open request whose deleted base is its stack's `base_ref` is retargeted to the repository's default branch in its own transaction, under the stack row lock, instead of being handed to `closeDeleted`. One place, the push path, which is the only route that deletes a branch an open request compares.
2. **Retarget inside `closePullRequest`, as `advanceStack` does.** Every close would have to tell a base deletion from any other close; only one caller deletes branches, so this spreads a push rule over every route.
3. **GitHub's 2020 rule for every request.** Rejected: GitHub did not do it.

## Design

### Retargeting a stack whose base was deleted

In `PullRequestPushesService.recordDeletions`, after the requests whose head went have closed (as now) and before the requests whose base went are closed, each stack of the repository whose `base_ref` is a deleted branch, other than the default branch, is retargeted in one transaction of its own. Under the base-branch locks of the deleted branch and the default branch (sorted), then the stack row, it takes every open entry whose base is the deleted branch and whose issue was created before the push was received, issue then request locked as `closePullRequest` takes them. An entry is retargeted when:

- the default branch still exists (`branchTip`) and is not its head, and
- no other open request already compares its head with the default branch (the `pull_request_open_branch_idx` savepoint `advanceStack` uses).

A retargeted entry's `base_ref` becomes the default branch; its issue records `base_ref_deleted` then `automatic_base_change_succeeded` (details `{ from, to }` for Ghost's own timeline), both with the pusher as actor and no commit; `issue.edited` is published. When any entry was retargeted the stack's `base_ref` becomes the default branch. After the commit each retargeted request's pull refs are re-synced (`syncInBackground`). The close that follows already leaves a request whose base changed since it was read open (`onBase`), so an entry not retargeted closes as today.

### `base_ref_deleted` on closes

`closeDeleted` records `base_ref_deleted` (actor the pusher, no commit) before the close when the request closes because its base was deleted, the way it records `head_ref_deleted`. A request whose head and base both went records only `head_ref_deleted`, as GitHub's head case does.

### New issue event types

`issueEventType` gains `base_ref_deleted` and `automatic_base_change_succeeded` (migration `0094`). Ghost's own timeline serves them, and the web app words them "deleted the base branch" and "changed the base branch automatically". The GitHub REST and GraphQL timeline items for them come with part 3, as for the other stack events.

### Stack numbers

`StacksService.create` takes its number from `repository.last_issue_number + 1`, the counter issues and pull requests use, so a stack leaves a gap in the issue numbers. `last_stack_number` is dropped in `0094`. Existing stacks keep their numbers. `GET /issues/{n}` and `GET /pulls/{n}` for a stack's number answer 404, which they already do for a number with no issue.

### Docs

- 0044: a deleted stack base retargets the stack instead of closing its bottom; every base-deleted close records `base_ref_deleted`. The "until a later part" consequence goes.
- 0045: stack numbers come from the issue sequence; the "until a later part" consequence goes.

## Testing

- e2e in `pull-requests-merged-by-push.e2e-spec.ts` or a new `stack-base-deletion.e2e-spec.ts`, one per observed row: plain base deleted (cut from a non-default branch), base that was the head of a merged request into a non-default branch, base that was the head of an open request, unmerged middle head deleted, unstacked request on a deleted base. Each asserts state, `base.ref`, the stack's `base.ref` and the timeline event order against the table above.
- The refusals: a duplicate open request on the default branch, and a request whose head is the default branch, close.
- Stack numbers: with #1–#3 open, `POST /stacks` answers `number: 4`, and the next issue is #5.

## Left to the builder

- Where the retarget lives (a function under `lib/pull-requests` next to `advanceStack`, or a private method), and whether it shares code with `advanceStack`.
- How the default branch's existence is checked under the lock. Nothing found refuses a push deleting it, so the retarget checks the default branch's tip with `branchTip` after taking its base-branch lock (in sorted order with the deleted branches), and closes as today when it is gone.
