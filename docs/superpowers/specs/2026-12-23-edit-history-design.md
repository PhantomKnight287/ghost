# Edit history and previous values in edit webhooks

Issues: #138 (edit history), #341 (`replies` route, folded in).

## Intent

Ghost overwrites what an edit replaced, and its `*.edited` webhooks carry only ids. A person loses what a description said before, and sync.ghost cannot tell a renamed label from a new one. This keeps each replaced value as a revision, hands it to webhook receivers as `changes`, and exposes it through GraphQL the way GitHub does.

## Goals

- **Revisions.** Editing any field below stores the previous value, the editor and the time.

  | Object | Fields |
  | --- | --- |
  | Issue | title, body |
  | Pull request | title, body, base branch |
  | Issue and pull request comment | body |
  | Review | body |
  | Review comment | body |
  | Label | name, color, description |
  | Release | name, tag, body |
  | Repository | name, description, default branch |

- **`changes` in every edit event**, GitHub's shape: one key per changed field, `{ from }` holding the previous value.
- **Review edits exist.** `PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}` edits a review body, and `pull_request.review_edited` and `pull_request.review_comment_edited` events announce review and review comment edits.
- **GraphQL**: `lastEditedAt`, `editor` and `userContentEdits` on `Issue`, `PullRequest` and `IssueComment`.
- **sync.ghost** passes `changes.name.from` of a Ghost `label.edited` as `previousName`.
- **#341**: `POST /pulls/{n}/comments/{id}/replies` answers 201 with the reply, 404 when the comment is not on that pull request, 422 for a reply to a reply.

## Non-goals

- The web "edited" marker and history dropdown, and deleting a revision. `deleted_at` and `deleted_by_id` are in the table for it, but nothing sets them yet. Both go in the PR's gaps.
- REST `last_edited_at` and `editor`: GitHub's REST API does not return them on issues, comments or reviews, only GraphQL does, and 0040 makes the GitHub layer a translation.
- GraphQL nodes for reviews and review comments; Ghost has none yet.
- Backfilling revisions for edits made before this ships.

## Design

### Storage

One table, `content_edit`, rather than a table per object: every row has the same shape and is read the same way.

| Column | Notes |
| --- | --- |
| `id` | `cedit_` cuid |
| `repository_id` | cascade; revisions leave with their repository |
| `target_type` | enum: `issue`, `issue_comment`, `review`, `review_comment`, `label`, `release`, `repository` |
| `target_id` | the target's text id; no foreign key, since one column cannot reference seven tables, so a deleted target leaves its rows until the repository goes (a gap) as the target |
| `editor_id` | user, `set null` |
| `changes` | jsonb: `{ [field]: previousValue }`, one row per edit holding every field that changed |
| `edited_at` | timestamptz ([0018](../../0018-timestamps-are-timestamptz.md)) |
| `deleted_at`, `deleted_by_id` | for deleting a revision later: it keeps its row and loses its `changes`; nothing writes them yet |

Index on `(target_type, target_id, edited_at desc)`.

A row per edit, not per field, so an edit that changes title and body reads as one entry in history and one `changes` object in the event.

### Recording

`recordEdit(tx, { repositoryId, target, editorId, before, after })` in `lib/edits/`. It compares the fields it is given, inserts a row holding the previous values of those that differ and returns that `changes` object, or null when nothing changed. Callers publish their event with `changes` only when it is non-null, which also makes the "did anything change" check, currently written five different ways, one function.

### Events

`changes` rides in the stored event payload next to the ids, so a retry or a late fanout sends what was true at the edit. `WebhookBody` gains `changes?: Record<string, { from: unknown }>`.

New events, `pull_request.review_edited` and `pull_request.review_comment_edited`, join `@ghost/webhooks` and `docs/webhooks.md`. Their GitHub names are `pull_request_review.edited` and `pull_request_review_comment.edited`; Ghost names them in its own `pull_request.` family like the other review events.

A rename of a repository carries `changes.name.from`, which is also what GitHub's `repository.renamed` carries.

### GraphQL

`lastEditedAt` is the newest revision's time, `editor` its editor, `userContentEdits` a connection newest first with `createdAt`, `editedAt`, `editor`, `deletedAt`, `deletedBy`, `diff` (the previous value, null when deleted). Counts of edits are read for a page of nodes in one query, never one per node.

### Review body edit

Same rules as editing a comment: only the author. A review's body may be null; setting it to an empty string clears it.

### Replies route (#341)

Reuses the `in_reply_to` path of `POST /pulls/:number/comments`.

## Anti-goals

- Reshaping helpers ([code standards](../../code-standards.md) 2): `recordEdit` returns the `changes` the event needs, the webhook body copies it as is.
- A second "did this change" check per service.

## Verification

Integration tests per object: edit, assert revision and event `changes`; no-op edit stores nothing; GraphQL returns history; review PUT; replies route; sync handler test for `previousName`; webhook format spec for the new events.
