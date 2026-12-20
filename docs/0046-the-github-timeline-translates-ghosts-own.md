# 0046 — GitHub's timeline translates Ghost's own

**Status:** adopted

## Decision

Ghost serves GitHub's timeline in GraphQL, as `timelineItems` on `Issue` and `PullRequest`, and in REST, as `GET /issues/{n}/timeline`, `GET /issues/{n}/events`, `GET /issues/events/{id}` and `GET /issues/events`. Both translate `IssuesService.getTimeline`, the timeline Ghost's own API and web app read, so there is one definition of what a timeline holds. The repository's event list and one event by id read the same event rows through the same mapping. Issue events have a numeric id for GitHub's REST `id`.

Each Ghost item maps to one GitHub type: comments, reviews, cross-references, commits, and the events in `lib/github/timeline.ts`, stack events included. `opened`, `edited` and `rules_bypassed` have no GitHub type and do not appear. A commit that mentions an issue is GitHub's commit reference, which Ghost does not produce. Every member of GitHub's two timeline unions, and every `itemTypes` value, is declared, so a query naming a type Ghost never produces, such as `MentionedEvent`, validates and finds nothing.

A page is cut in memory from the whole timeline, which is filtered by `itemTypes` and `since` and paged by a cursor that names an item by its time and id, so a cursor stays valid while items are added.

What points into a repository the reader cannot read answers null, and the event stays: a `ClosedEvent`'s `closer`, and a REST `closed` event's `commit_id`. Cross-references from such repositories are left out, as Ghost's own timeline leaves them out.

`PullRequest.stack` and `stackEntry` answer the stack a request is in, null outside one. The stack resolves through `node(id:)` by the id REST answers as `node_id`.

`pull_request.stacked` is published once for each request that joins a stack, on create and on add, and never on unstack, as GitHub sends it. Its payload carries the stack as it was when the request joined, so a delivery made later still says what happened. Every pull request event's body carries the request's current stack.

## Why

GitHub's clients read stack events through the timeline, and Ghost served no GitHub timeline. Translating the one Ghost already has keeps the web app's view and the API's from drifting apart. The GitHub layer only translates ([0040](0040-github-compatibility-is-a-translation-layer.md)).

## Consequences

- Every page reads the whole timeline. A request with thousands of items pays for that on each page; moving to a paged query in the database is the next step if it shows up.
- A timeline commit reads git only for the commits on the page: GraphQL when a query asks for `commit`, REST for each `committed` item. One the repository no longer holds answers what the event stored. REST's `tree` and `parents` are empty, as Ghost's `GET /commits/{sha}` has them.
- `base_ref_deleted` records the deleted branch, which `BaseRefDeletedEvent.baseRefName` answers; 0095 filled it in for events recorded before.
- Stack events name the stack by its numeric id, which `AddedToStackEvent.stackId` answers even after the stack is dissolved.
- Requested teams appear on timeline events as Ghost's `reviewRequests` shows them, to any reader of the repository.
