# Edit history and previous values in edit webhooks

Issues: #138 (edit history), #341 (`replies` route, folded in).

## Intent

Ghost overwrites what an edit replaced, and its `*.edited` webhooks carry only ids. A person loses what a description said before, and sync.ghost cannot tell a renamed label from a new one. This keeps each replaced value as a revision, hands it to webhook receivers as `changes`, and exposes it through GraphQL the way GitHub does.

## Goals

- **Revisions.** Editing any field below stores the previous value, the editor and the time.

  | Object                         | Fields                            |
  | ------------------------------ | --------------------------------- |
  | Issue                          | title, body                       |
  | Pull request                   | title, body, base branch          |
  | Issue and pull request comment | body                              |
  | Review                         | body                              |
  | Review comment                 | body                              |
  | Label                          | name, color, description          |
  | Release                        | name, tag, body                   |
  | Repository                     | name, description, default branch |

- **`changes` in every edit event**, one key per changed field, `{ from, to }`; `from` is GitHub's shape.
- **Review edits exist.** `PUT /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}` edits a review body, and `pull_request.review_edited` and `pull_request.review_comment_edited` events announce review and review comment edits.
- **GraphQL**: `lastEditedAt`, `editor`, `includesCreatedEdit` and `userContentEdits` on `Issue`, `PullRequest`, `IssueComment`, `PullRequestReview` and `PullRequestReviewComment`.
- **REST**: `last_edited_at` and `editor` on the same five.
- **Web**: an "edited" marker on descriptions, comments, reviews and line comments, opening a list of versions, each shown as a diff against the one before.
- **Deleting a version**, by whoever wrote it or an admin.
- **sync.ghost** passes `changes.name.from` of a Ghost `label.edited` as `previousName`.
- **#341**: `POST /pulls/{n}/comments/{id}/replies` answers 201 with the reply, 404 when the comment is not on that pull request, 422 for a reply to a reply.

## Non-goals

- A visible history for labels, releases and repositories. GitHub shows none; their edits are stored and sent to webhooks.
- Backfilling revisions for edits made before this ships.

## Design

### Storage and recording

See [0047](../../0047-edits-are-one-table-with-the-previous-values.md).

### Events

`changes` rides in the stored event payload next to the ids, so a retry or a late fanout sends what was true at the edit. `WebhookBody` gains `changes?: Record<string, { from: unknown; to: unknown }>`.

New events, `pull_request.review_edited` and `pull_request.review_comment_edited`, join `@ghost/webhooks` and `docs/webhooks.md`. Their GitHub names are `pull_request_review.edited` and `pull_request_review_comment.edited`; Ghost names them in its own `pull_request.` family like the other review events.

A rename of a repository carries `changes.name.from`, which is also what GitHub's `repository.renamed` carries.

### Reading

`bodyVersions` (`lib/edits/body-edits.ts`) is the one definition of a history: newest first, ending with the original. GraphQL answers it through a loader that reads a page of nodes in one query, with `diff` holding the whole text each edit left, as GitHub's does.

Ghost's own API serves it at `GET repositories/:username/:repo/revisions/:targetType/:targetId`, with `viewerCanDelete` per version, and `DELETE …/revisions/:revisionId` deletes one. Issues, comments, reviews, line comments and a pull request's detail carry `lastEdit: { editedAt, editorUsername } | null`, so a page shows the marker without another request and loads the history when it is opened.

### Review body edit

Same rules as editing a comment: only the author. A review's body may be null; setting it to an empty string clears it.

### Replies route (#341)

Reuses the `in_reply_to` path of `POST /pulls/:number/comments`.

## Anti-goals

- Reshaping helpers ([code standards](../../code-standards.md) 2): `recordEdit` returns the `changes` the event needs, the webhook body copies it as is.
- A second "did this change" check per service.

## Verification

Integration tests per object: edit, assert revision and event `changes`; no-op edit stores nothing; GraphQL returns history; review PUT; replies route; sync handler test for `previousName`; webhook format spec for the new events.
