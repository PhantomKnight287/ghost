# 0045 — Stacks are rows, and a stack merges as one push

**Status:** adopted

## Decision

A stack is stored in rows of its own: `pull_request_stack` (a stable per-repository `number` that is never reused, the base branch, its creator), `pull_request_stack_entry` (a request is in at most one stack, at a `position` counted from the base) and `pull_request_merge_request` (one row per `merge-async` call). A stack's `number` is the next one on the repository's issue counter, as on GitHub, so it leaves a gap in the issue numbers and never equals an issue or pull request opened since; stacks made before this kept numbers of their own, which may equal an issue's, and the counter was raised past every number the old stack counter gave out, so no new stack repeats one, a dissolved stack's included. While an API from before that migration may still be serving, a new stack takes the next number past both counters and moves both, so neither can repeat it. Creating a stack is refused while an import runs, and a failed import is not retried once the repository has had a stack, even a dissolved one, as for an issue. A merge and an `add` read the stack's base under its row lock, since a deleted base can move it. `open` is computed: a stack is open while any entry is not merged, and a stack whose entries all merged is complete and cannot be extended. Creating, adding to, unstacking and merging a stack take the stack row with `FOR UPDATE NOWAIT`, and a lock they cannot get answers 409.

Merging a request in a stack merges the group: the request and every unmerged entry below it. A request that is not stacked is a group of one, so `PUT /pulls/{n}/merge-async` works on any request. The merge commits are built one after another in the base cache, bottom up, and the base branch then moves once, from its old tip to the last commit, through one `commitPush` ([0005](0005-single-commit-point.md)). Inside that transaction every request is locked in position order, checked to still be open, not a draft and on the head the merge was built from, and marked merged with its own merge commit. Each request above the bottom of the group is applied as a change from the head of the entry directly below it, merged or not, to its own head, so merge, squash and rebase each give the history that merging each request on its own from the bottom would. Every request is judged against the stack base with the single merge's rules, and one refusal fails the group.

A merged request above the bottom of its group gets `closed_base_sha` set to the head of the request below it. A merged request is read from `mergeBase(mergeCommit^1, head)` ([0027](0027-squash-and-rebase-carry-the-head-along.md)), and after a squash or rebase that parent holds a copy of the lower request but not its head, so every upper request would show the whole stack's diff. This widens the meaning of `closed_base_sha` set in [0043](0043-closed-pull-requests-keep-their-range.md) from "closed without Ghost merging it" to "the base this request's range is read from once it stops being open".

The next unmerged request above the group is retargeted to the stack base. That rule lives in `closePullRequest`, so every route follows it, including a request merged by a push that brings its head into its base, or by a close whose base already holds the head (0043, 0044), as Ghost Sync does. When the merged request is the lowest unmerged entry and its base is the stack base, the next entry is retargeted. An entry merged into anything else, such as folded into the request below it by a push to that request's branch, stays in the stack as merged and retargets nothing.

Changing the base of a request in a stack is refused with 422, as `gh stack` itself refuses it: the Stacks API owns base relationships. A base change on any other request is refused when the request is not open, the branch does not exist, it equals the head, or an open request already compares the same head and base. Otherwise it records `base_ref_changed` and re-syncs the pull refs.

A merge is owned by the API instance running it, which holds a Postgres session advisory lock keyed on the merge request id on a connection it keeps open until it finishes. A `pending` row is settled only by whoever can take that lock, which means its owner is gone. Settlement runs at each instance's startup and whenever a poll reads a `pending` row: the row becomes `merged`, with the request's merge commit, if its request is merged, and `failed` with "The merge was interrupted; try again." otherwise.

`PUT /pulls/{n}/merge` and GraphQL `mergePullRequest` refuse a stacked request with 405 and a message pointing at `merge-async`. Ghost's own merge route merges the group through the same service and waits, so the web app keeps working.

## Why

`gh stack` and GitHub's Stacks API need a stack with a stable `number`, `unstack` and an asynchronous merge. A stack derived from base and head chains can carry none of them.

Moving the base once means a stack merge never leaves the base half moved, or requests marked merged that are not on it. A restart leaves the whole merge done or not done. Merging in a background task, as `PullRefsService.syncInBackground` does, keeps the 202 `pending` contract without a worker queue, and a failed merge must not be retried blindly. Settling by advisory lock means a rolling deploy never fails a merge another instance is still running.

Retargeting from `closePullRequest` keeps a stack coherent however its bottom request ended up merged.

## Consequences

- Ghost has no merge queue and no auto-merge, so `merge_action: merge_queue` is refused with 422 and `autoMergeRequest` stays null. There is no server-side "Rebase stack": authors use `gh stack rebase`.
- A pending merge request is served for 24 hours after its last update, then answers 404. Expired rows are pruned whenever a new one is stored.
- Closing a request leaves it in its stack, and a merge across a closed request is refused. Unstack keeps entries that are merged or part of a pending merge request, with their positions, gaps included.
- Deleting a stack's base branch moves the stack to the default branch ([0044](0044-deleting-a-branch-closes-its-pull-requests.md)).
- A merged upper request keeps `base_ref` = the branch of the request below; its range is read from `closed_base_sha`, the head of that request.
- Stacks do not cross forks, as on GitHub. GraphQL stack types, the timeline and the webhooks are in [0046](0046-the-github-timeline-translates-ghosts-own.md).
- The web app shows a request's stack, names in the merge panel the requests a merge also merges, and creates, extends and unstacks stacks through Ghost's own stack routes. Its `merge-requirements` judges the group once with the merge's own build and judge, never each lower entry alone, and reports an entry that is a draft, closed or not rebased as a blocker without building anything.
