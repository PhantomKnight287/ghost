# Stacked pull requests, part 4: the web app

Issue: #335. Part 4 of four (see [part 1](2026-12-15-stacked-pull-requests-design.md), [part 2](2026-12-19-stacked-pull-requests-part-2-design.md) and [part 3](2026-12-19-stacked-pull-requests-part-3-design.md)).

## Intent

Parts 1 to 3 made stacks work for `gh stack` and GitHub clients. Ghost's own web app still knows nothing about them. A person on a stacked request sees an ordinary request, and pressing Merge on #3 silently merges #1 and #2 too (the Ghost-native merge route merges the group and waits). This part makes stacks visible and manageable in the browser, so that a stack is usable by someone who never runs `gh stack`.

## Goals

- **See the stack.** A stack panel on the pull request page lists every entry in position order, with its state (open, draft, closed, merged), and marks the current one. Pull request lists show a small "2 of 3" badge on stacked requests. The timeline renders `added_to_stack`, `removed_from_stack` and `base_ref_changed`.
- **Merge knowing what happens.** The merge panel names the requests that merging will also merge. It disables Merge, with the reason, when a lower entry is a draft, is closed, or would fail a rule, since the whole group would fail.
- **Manage a stack.** Create a stack from a set of requests, add a request on top, and unstack, from the web app.
- **Ghost-native stack routes** on the API for all of the above, backed by the existing `StacksService`.

## Non-goals

- A server-side "Rebase stack". Part 1 scoped it out (authors use `gh stack rebase`); the repository records no further reason. If wanted, it is its own part: it force-pushes several heads at once.
- Merge queue and auto-merge (Ghost has neither).
- Creating a request "on top of" the current one from the create form.
- Reordering entries. A stack's order follows its branches.
- Changes to the GitHub-compatible layer.

## Anti-goals

- A second definition of stack rules. The web routes call `StacksService` and `StackMergeService`; they do not re-implement chain rules, locking or merge checks.
- A merge button that looks enabled and then fails because of a lower entry the page could have named.
- The web app calling the GitHub-compatible routes. The GitHub layer only translates ([0040](../../0040-github-compatibility-is-a-translation-layer.md)).

## Constraints

- [Code standards](../../code-standards.md): controllers and resolvers pass values through and services decide, services throw `DomainError`s, one-line comments that say why.
- Stack rules, `FOR UPDATE NOWAIT` locking (409 on a busy stack) and the group merge stay as [0045](../../0045-stacks-are-rows-and-merge-as-one-push.md) records them.
- Ghost-native routes live under `repositories/:username/:repo/…`, as the neighbouring pull request routes do, and appear in the generated OpenAPI types the web app reads (`@/lib/api/v1`).
- Permissions: reading a stack needs read access to the repository; create, add and unstack need write access, as the GitHub-compatible routes do.

## Approaches

- **A. Ghost-native stack routes over `StacksService` (chosen).** The web app uses its own API like everywhere else, and the GitHub layer stays a translation. Costs new controller, DTOs and OpenAPI entries.
- **B. The web app calls the GitHub-compatible routes.** Less API work, but it breaks 0040's separation and needs token handling the web app does not have for those routes.

The user chose A.

## Design

### API (Ghost-native)

- `GET repositories/:username/:repo/stacks/:number`: the stack with its entries (number, title, state, draft, merged, author, base and head refs, position).
- `POST repositories/:username/:repo/stacks` with `numbers` (bottom to top): create.
- `POST repositories/:username/:repo/stacks/:number/add` with `numbers`: add on top.
- `POST repositories/:username/:repo/stacks/:number/unstack`: removes unmerged entries not part of a pending merge. Answers the stack, or no content when dissolved.
- `GET repositories/:username/:repo/pulls/:number` and the pulls list carry `stack: { number, size, position } | null`, read with the existing one-query `stackOf` for a page.
- `GET repositories/:username/:repo/pulls/:number/merge-requirements` additionally lists the lower entries a merge would include, with each entry's structural blockers (draft, closed, not rebased onto the entry below). It also judges the whole group once, the way the group merge does, against the stack base's final merge commit, and reports any ruleset refusal as one message on the request being merged. It does not judge each lower entry on its own, since that can disagree with what the merge does. It runs only for a stacked, otherwise mergeable request, and never once per entry.
- Errors map to the status the services already throw (422 invalid stack or locked, 409 busy, 404 missing).
- `:number` in the stack routes is the stack's own number, as in the GitHub-compatible controller; `numbers` in create and add are pull request numbers. _(Builder-check call.)_
- Create answers 201 and add answers 200, both with the stack. Unstack answers 200 with the stack, or 204 when it dissolved, mirroring the GitHub-compatible controller; the web client handles both. _(Builder-check call.)_
- A stack lives in one repository, so read access to the repository is enough to read every entry in it. Any writer can stack other people's requests, as on the GitHub routes. _(Builder-check call.)_
- `merge-requirements` keeps answering an error for a request that is not open, and the page does not call it then, so a merged or closed request shows no merge panel and no stack merge line; the stack panel still shows. _(Builder-check call.)_

### Web

- **Stack panel** on `pull/[number]` (sidebar, under reviewers), shown only for a stacked request. Each row links to its request. Merged entries are muted, the current entry is marked, and a closed or draft entry says so.
- **Merge panel:** when the request is stacked and has unmerged entries below it, a line "Merging also merges #1 and #2" with links. A blocked lower entry disables Merge and names the entry and why.
- **List badge** on `pulls/page.tsx`: "2 of 3".
- **Timeline:** the three event types render with the request or stack they name, in the existing `components/issues/timeline`.
- **Manage:** on the stack panel, "Add a request" (a picker of open, unstacked requests in this repository whose base is the current top's head), and "Unstack". Creating a stack starts from a request page: "Stack with…" picks the requests above it in the chain. Every action shows the service's own error message on 422 and 409.

## Left to the builder

- Exact component structure and styling, following the existing sidebar and merge panel.
- Which unstacked requests the add picker offers, as long as it never offers one `assertChain` would refuse (the API stays the judge; the picker only narrows).
- How "Stack with…" proposes candidates (for example, open requests whose base is this request's head, repeated up the chain).
- How the group judgment is exposed without building the merge for real (it must not move the base or write anything), as long as it uses the same judge as the merge.

## Testing

- **API e2e:** the Ghost-native stack routes' full cycle (create, add, get, unstack, 422, 409, 404, permissions), `stack` on the pull and the list, and the merge-requirements stack part, including a draft lower entry and a rule that would fail.
- **Web:** component tests for the stack panel and merge panel states, the same way the existing review-bar and file-tree tests are written.
- `openapi` generation and `check-types` in `apps/api` and `apps/web`.
