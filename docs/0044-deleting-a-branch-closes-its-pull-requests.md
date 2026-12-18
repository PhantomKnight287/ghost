# 0044 — Deleting a branch closes the open pull requests that compare it

**Status:** adopted

## Decision

A push that deletes a branch closes every open pull request whose head or base is that branch, as GitHub does. A request whose head branch was deleted gets a `head_ref_deleted` event, carrying the commit the branch pointed at, before its close. The request keeps the range it closed on ([0043](0043-closed-pull-requests-keep-their-range.md)), taking the deleted branch's last commit as that side's tip, so it still reads as the change it was.

This applies to a fork's head branch too: the push that deletes it lands in the fork, and the requests it heads close the same way.

A request whose deleted head its base already holds through a merge commit is recorded as merged instead, as a close is. Ghost Sync deletes a branch GitHub merged right after mirroring the merge, and either push can be recorded first. When the same push moves the base and deletes the head, the base before that push is known, so a head it brought in is merged by it, a fast-forward included.

A deleted fork head is copied into the base's pull refs before the close, under the same quota as any pull ref write, so the range it keeps can be read. If the copy fails, the request closes with no range.

Restoring the branch lets the request be reopened; reopening already requires its head branch to exist.

Deleting a branch through the API is still refused while an open pull request compares it, so only a push closes requests this way.

## Why

A request whose head branch was gone stayed open with nothing to diff, update or merge. Ghost Sync mirrors every GitHub branch deletion, so each Renovate pull request merged on GitHub left an open, empty copy on Ghost (#313–#323, closed by hand).

GitHub closes a request whose base branch is deleted too, unless it retargets it. Ghost cannot retarget a pull request, so it closes it.

## Consequences

- A request opened while its head or base branch is missing, before the push that deleted it is recorded or from before this decision, still reads at its last known head with nothing to merge rather than answering 404.
- Restoring a deleted head branch records no event and reopens nothing by itself.
- Only requests opened before the deleting push was received are closed by it; one opened on a branch restored since stays open.
- Deleting a base branch closes a request even when it is stacked on that branch, until a later part of [0045](0045-stacks-are-rows-and-merge-as-one-push.md) moves such requests instead.
