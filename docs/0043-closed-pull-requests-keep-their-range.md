# 0043 — A closed pull request keeps its range, and a push that brings a head into its base merges it

**Status:** adopted

## Decision

A pull request that closes without Ghost merging it stores the base tip it closed on in `closed_base_sha`, and the head tip in `head_sha`. From then on its diff, files and patches are read between those two commits, whatever happens to the branches. Reopening clears `closed_base_sha`, so the request follows its branches again.

A push that moves a branch so that it now contains the head of an open pull request into that branch merges the request, as GitHub does for a merge made outside it. The request records the commit through which the head landed as `merge_commit_sha` (the merge commit, or the head itself after a fast-forward), and the base tip just before the push as `closed_base_sha`. Its issue closes with a `merged` event.

Closing a request whose base already holds its head through a merge commit records that merge instead of a close: the merge commit, and its first parent as `closed_base_sha`. Ghost records a push's merges after answering the push, so a close sent right after it, as Ghost Sync sends for a request merged on GitHub, can arrive first.

Requests closed before this are repaired by `src/scripts/backfill-closed-pull-requests.ts`: a head that reached the base through a merge commit makes the request merged by it, a fast-forward is reported and left, and anything else is pinned to the branches as they stand.

## Why

A closed request used to be diffed against the live tips of its branches. Once its head reached the base by any route other than Ghost's own merge, the merge base became the head and the request showed no changes. Ghost Sync hits this on every pull request merged on GitHub: the merge reaches Ghost as a push to the base, and Sync closes the Ghost copy.

`merge_commit_sha^1` cannot stand in for the base before a merge made outside Ghost. After a fast-forward the landing commit is the head, and its first parent is one of the request's own commits. The push itself knows the base it replaced, so that is what is kept.

## Consequences

- A request merged by a push reads the same as one Ghost merged: state `merged`, a merge commit, and the diff it had before.
- Ghost Sync needs no change. It pushes a merged request's base before closing the Ghost copy, and stops when that copy already reads as merged; if its close wins the race, the close is recorded as the merge.
- Only pushes Ghost receives are seen. A head that lands in the base while the request is closed leaves it closed, read from the range it closed on.
- A request closed while either branch is already gone, while its base cannot read its head because the pull ref copy was blocked, or while git fails, keeps no range and is read as before. A close never waits on git storage; the backfill pins such a request later.
- The backfill cannot recover the base before a fast-forward; those requests stay as they were. It also leaves, and reports, a request whose head the base cannot read, or whose head branch is gone while its pull ref copy was blocked, since that ref may be older than the head it closed on. Its writes land only while the request is still on the closure it inspected.
- [0045](0045-stacks-are-rows-and-merge-as-one-push.md) widens `closed_base_sha` to a merged request in a stack, where it holds the head of the request below, so the request is read from its own range.
