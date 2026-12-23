# 0047 — Edits are one table holding what each edit replaced

**Status:** adopted

## Decision

`content_edit` has one row per edit of an issue, pull request, comment, review, review comment, label, release or repository. `changes` holds the previous value of each field that edit changed, so the row is the edit and the current value stays on the object. `target_id` has no foreign key, since one column cannot reference seven tables, so deleting a target leaves its edits behind until the repository is deleted; purging them with the target is a known gap.

The same `changes`, in GitHub's shape (`{ field: { from } }`), is stored on the outbox event, so a retried or late delivery sends what was true at the edit rather than what the row holds by then.

`recordEdit` is the one place that decides whether an edit changed anything. A service publishes its `*.edited` event when it returns changes and not otherwise, so an edit that changes nothing leaves no revision and no event.

## Why

A table per object repeats the same five columns seven times and makes "what changed on this thread, whatever it was" seven queries. Storing the previous value rather than the next one means the newest row is the latest edit's `from`, and the object itself is always the newest text, with nothing to reconcile. A row per edit, not per field, keeps an edit that changed a title and a body as one entry in history and one `changes` in the event.
