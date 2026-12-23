# Edit history implementation plan

Spec: [edit-history design](../specs/2026-12-23-edit-history-design.md).

1. **Table and recorder.** `content_edit` schema + migration; `lib/edits/record-edit.ts` with unit tests.
2. **Issues and pull requests.** Wire title, body, base branch; payload `changes`; tests.
3. **Comments, labels, releases, repositories.** Same wiring and tests.
4. **Reviews.** Review body edit service + PUT route; review and review comment edit events with `changes`; register events in `@ghost/webhooks`.
5. **Webhook body and docs.** `WebhookBody.changes`, fanout copies it, message formats, `docs/webhooks.md`.
6. **Reading.** `bodyVersions`; GraphQL and REST fields; the revisions API with delete; the web marker, menu and diff.
7. **sync.ghost.** `previousName` from `changes.name.from`.
8. **#341.** `replies` route, OpenAPI entry, docs line.
9. **Verify.** `check-types`, lint, tests, standards script; open the PR with `## Gaps`.
