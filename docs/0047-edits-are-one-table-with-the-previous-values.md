# 0047 — Edits are one table holding what each edit replaced

**Status:** adopted

## Decision

`content_edit` has one row per edit of an issue, pull request, comment, review, review comment, label, release or repository. `changes` holds the previous value of each field that edit changed; the current value stays on the object. `target_id` has no foreign key, since one column cannot reference seven tables, so whatever deletes a target calls `forgetEdits` in the same transaction.

`recordEdit` is the one place that decides whether an edit changed anything. A service publishes its `*.edited` event when it returns changes and not otherwise. The value it is given as `before` is read under a row lock, and the edit is stamped with `clock_timestamp()`, so edits made at once are recorded one after the other.

The outbox event stores the same fields as `{ field: { from, to } }`, so a retried or late delivery sends what was true at the edit. `from` is GitHub's; `to` is there because the object in the delivery is read later, and may already be another edit further on.

**History is of bodies.** "Edited", `lastEditedAt` and the list of versions count only edits that changed a body, as on GitHub. A rename or a retarget is a timeline event. Label, release and repository edits are stored and sent to webhooks, and shown nowhere.

**A version's text is on the edit after it.** `bodyVersions` turns the rows and the current body into the versions a reader sees, for Ghost's API and GraphQL alike. So the current text has no row and cannot be deleted, and the author of a version is the editor of the edit before the row that holds it, or the object's author for the original.

**Deleting a version** takes having written it, or admin. It nulls every value on the row and keeps the row, so the history still shows that something was there and who removed it. It does not reach webhook deliveries: every event sent while the text was current carries it too, and receivers have their copies, so the page says to replace a leaked secret.

## Why

A table per object repeats the same columns seven times. Storing the previous value rather than the next one costs nothing for the many objects never edited and gives webhooks their `from` directly. A row per edit, not per field, keeps an edit of a title and a body as one `changes` in the event.
