# Stacked pull requests, part 4: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stacks are visible and manageable in Ghost's web app, and merging a stacked request says what else it merges.

**Architecture:** Ghost-native stack routes sit over the existing `StacksService` and `StackMergeService`. `merge-requirements` gains a stack section that reuses the group merge's own build and judge, which `StackMergeService` factors out. The web app reads that section and the new routes through server actions, as its other pull request actions do.

**Tech Stack:** NestJS and Drizzle (`apps/api`, `bun run test` and `bun run test:e2e`), Next.js with `openapi-fetch` types and `next-safe-action` (`apps/web`, `bun test`).

**Spec:** `docs/superpowers/specs/2026-12-20-stacked-pull-requests-part-4-design.md`. Read it first, with [0045](../../0045-stacks-are-rows-and-merge-as-one-push.md).

## Global constraints

- Follow `docs/code-standards.md`: controllers pass values through and services decide, services throw `DomainError`s, each comment and string is one line, comments say why, no `to<Format>` reshaping helpers.
- The GitHub layer (`apps/api/src/github/**`) is not touched ([0040](../../0040-github-compatibility-is-a-translation-layer.md)). The web app calls only Ghost-native routes under `repositories/:username/:repo/…`.
- Stack rules, `FOR UPDATE NOWAIT` locking and the group merge stay as 0045 records them. The routes call `StacksService` and `StackMergeService` and re-implement none of it.
- Ghost-native stack routes: `:number` is the stack's own number, and `numbers` in create and add are pull request numbers. Create answers 201, add 200, and unstack 200 with the stack or 204 when it dissolved.
- Read access reads a stack. Create, add and unstack need write access.
- `merge-requirements` still errors for a request that is not open, and the web page does not call it then.
- After any API DTO or route change, run `bun run openapi` in `apps/api`, then `bun run generate` in `apps/web`, and commit both outputs.
- Commit after each task, ending the message with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review focus

1. **A lower entry that blocks the merge:** a draft, a closed or an unrebased entry below the target. Merge shows disabled with the entry named, and the merge route still refuses it. Test: Task 3, Task 6.
2. **A ruleset that refuses the whole group:** the stack section reports one violation message, and no lower entry is judged alone. Test: Task 3.
3. **Judging must not change anything:** after `merge-requirements` on a stacked request, the base branch tip, every request's state and the rule suites are unchanged. Test: Task 3.
4. **A request that leaves its stack between page load and an action:** add, unstack or merge answers the service's 409 or 422, and the page shows that message and refreshes. Test: Task 2 (API), Task 5 (web toast).
5. **A merged or closed request in a stack:** the stack panel shows, and no merge panel or "also merges" line appears. Test: Task 6.

---

### Task 1: `stack` on the pull request resource and the list

**Files:**

- Modify:
  - `apps/api/src/resources/pull-requests/dto/pull-request.dto.ts` (add `PullRequestStackDTO` and `stack` on `PullRequestDTO`)
  - `apps/api/src/resources/pull-requests/pull-requests.service.ts` (`getPullRequest` and `getPullRequests` fill `stack`)
- Test: `apps/api/test/pull-request-stack-fields.e2e-spec.ts`

**Interfaces:**

- Consumes: `StacksService.stackOf(pullRequestIds: string[]): Promise<Map<string, { id: number; number: number; size: number; position: number; baseRef: string }>>` (one query for a page).
- Produces: `PullRequestStackDTO { number: number; size: number; position: number }` and `PullRequestDTO.stack: PullRequestStackDTO | null`.

- [ ] **Step 1: Write the failing e2e test**, set up like `stack-merge.e2e-spec.ts` (branches `a ← b ← c`, requests #1, #2, #3, stacked through `StacksService.create`):
  - `GET …/pulls/2` has `stack: { number: 4, size: 3, position: 2 }`. A stack takes the next issue number, so it is #4 after three requests.
  - `GET …/pulls` has `stack` set on each stacked request and `null` on an unstacked one.
  - The list makes one stack query for the page (count queries with a spy on `StacksService.stackOf`: called once).
- [ ] **Step 2: Run it.** `cd apps/api && bun run test:e2e test/pull-request-stack-fields.e2e-spec.ts`. Expected: FAIL (`stack` undefined).
- [ ] **Step 3: Implement** the DTO and fill `stack` in both reads from `stackOf`.
- [ ] **Step 4: Run it again.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: stack on the pull request and the pull request list`.

### Task 2: Ghost-native stack routes

**Files:**

- Create:
  - `apps/api/src/resources/pull-requests/stacks.controller.ts`
  - `apps/api/src/resources/pull-requests/dto/stack.dto.ts`
  - `apps/api/test/pull-request-stacks.e2e-spec.ts`
- Modify: `apps/api/src/resources/pull-requests/pull-requests.module.ts` (register the controller)

**Interfaces:**

- Consumes `StacksService` (`create`, `add`, `unstack`, `get`) and the repository access the pulls controller uses.
- Produces, all under `repositories/:username/:repo/stacks`:
  - `GET :number` → `StackDTO`
  - `POST` with `CreateStackRequestDTO { numbers: number[] }` → 201 `StackDTO`
  - `POST :number/add` with `AddToStackRequestDTO { numbers: number[] }` → 200 `StackDTO`
  - `POST :number/unstack` → 200 `StackDTO`, or 204 with no body when dissolved (`@Res({ passthrough: true })`)
  - `StackDTO { number: number; baseRef: string; open: boolean; entries: StackEntryDTO[] }`, `StackEntryDTO { number: number; title: string; state: 'open' | 'closed'; merged: boolean; draft: boolean; authorUsername: string | null; baseRef: string; headRef: string; position: number }`

- [ ] **Step 1: Write the failing e2e tests**, against Ghost's own routes with a session, for these cases:
  - Create `{ numbers: [1, 2] }` → 201 with `number: 4` (the next issue number after three requests), `open: true`, entries `[1, 2]`.
  - The same call again → 422 `Pull request #1 is already in a stack`.
  - Add `{ numbers: [3] }` → 200 with three entries. `GET :number` equals it.
  - A stack that does not exist → 404.
  - Add while another connection holds `select … for update` on the stack row → 409.
  - Unstack → 204, then `GET` → 404. Unstack with #1 merged and #2 open → 200 with only #1 left. Unstack again → 422.
  - A reader without write access: `GET` → 200, every write → 403 or 404 as the pulls routes answer.
- [ ] **Step 2: Run them.** `bun run test:e2e test/pull-request-stacks.e2e-spec.ts`. Expected: FAIL (404s).
- [ ] **Step 3: Implement** the controller and DTOs. The controller passes values to `StacksService` and maps nothing else.
- [ ] **Step 4: Run them, then `bun run openapi`.** Expected: PASS, and `apps/api/openapi.json` changed.
- [ ] **Step 5: Commit** with `feat: Ghost-native stack routes`.

### Task 3: The group's blockers and verdict in `merge-requirements`

**Files:**

- Modify:
  - `apps/api/src/resources/pull-requests/stack-merge.service.ts`
  - `apps/api/src/resources/pull-requests/pull-requests.controller.ts` (`getMergeRequirements` also asks the stack section)
  - `apps/api/src/resources/pull-requests/dto/pull-request-changes.dto.ts` (`MergeRequirementsDTO.stack`)
- Test: `apps/api/test/stack-merge-requirements.e2e-spec.ts`

**Interfaces:**

- Produces on `StackMergeService`:

```ts
/** The unmerged entries a merge of this request takes in, bottom first, each with what blocks it. Never throws for a blocker: it reports it. */
inspectGroup(p: PullRequestRef & { requesterId: string }): Promise<{ stackNumber: number; includes: { number: number; title: string; blockers: ('draft' | 'closed' | 'not_rebased')[] }[] } | null>   // null: not stacked, or no unmerged entry below
/** Builds and judges the group's members the way mergeGroup does, and moves nothing: returns the violations and bypasses of the whole group. */
judgeGroup(p: PullRequestRef & { requesterId: string; method?: MergeMethod }): Promise<{ violations: RuleViolation[]; bypassed: RuleViolation[] }>
```

- `mergeGroup` calls the same extracted build-and-judge step as `judgeGroup`, so the two cannot drift (extract the loop at `stack-merge.service.ts` from `for (const [index, member] of members.entries())` through the verdicts; do not copy it).
- `MergeRequirementsDTO.stack: MergeRequirementsStackDTO | null` with `{ stackNumber: number; includes: { number: number; title: string; blockers: ('draft'|'closed'|'not_rebased')[] }[]; groupViolations: RuleViolationDTO[]; groupBypassed: RuleViolationDTO[] }`.
- `getMergeRequirements` fills `stack` whenever `inspectGroup` is non-null, so a blocker is always named. Only building and judging need an unblocked group and a viewer who can merge: otherwise `groupViolations` and `groupBypassed` are empty. Asked for no method, the group is judged under the first method the base allows, and under the others too when that finds something, keeping what every method refuses.

- [ ] **Step 1: Write the failing e2e tests** (stack #1, #2, #3 as in Task 1):
  - `merge-requirements` on #3 has `stack.includes` numbers `[1, 2]` and no blockers.
  - A draft #1 → `includes[0].blockers` is `['draft']`, `groupViolations` empty.
  - A closed #2 → `['closed']`. A #3 pushed without rebasing onto #2 → #3's own `blockers` is `['not_rebased']`.
  - A ruleset requiring one approval, with #1 not approved → one entry in `groupViolations`, none attributed to #1 alone.
  - After any call: `main`'s tip, the three requests' state and the count of rule suites are unchanged.
  - On an unstacked request → `stack: null`, and the existing fields are unchanged.
  - On a merged request → still the existing not-open error.
- [ ] **Step 2: Run them.** `bun run test:e2e test/stack-merge-requirements.e2e-spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `inspectGroup` (it shares `group()`'s membership and base reading, without throwing), extract the build-and-judge step, add `judgeGroup`, and wire the controller and DTO. Judging builds only unreferenced objects in the base cache, as `mergeGroup` does before its own judgment; it writes no ref and no row.
- [ ] **Step 4: Run them, plus `test/stack-merge.e2e-spec.ts` and `test/merge-methods.e2e-spec.ts`, then `bun run openapi`.** Expected: PASS, with the merge suites unchanged.
- [ ] **Step 5: Commit** with `feat: merge-requirements names the stack group and judges it once`.

### Task 4: Stack details on timeline events

**Files:**

- Modify: `apps/api/src/resources/issues/dto/issue.dto.ts` (`IssueEventDetailsDTO` gains optional `stackNumber`, `from`, `to`, `ref`)
- Test: `apps/api/test/issues-timeline.e2e-spec.ts` (add a case where the neighbouring timeline tests live)

**Interfaces:**

- Produces `IssueEventDetailsDTO { violations: RuleViolationDTO[]; stackNumber?: number; from?: string; to?: string; ref?: string }`. The service already selects these `details` keys.

- [ ] **Step 1: Write the failing test.** The Ghost timeline of #2 after stacking and a base change has `added_to_stack` with `details.stackNumber: 1`, `base_ref_changed` with `details.from` and `details.to`, and `base_ref_deleted` with `details.ref`.
- [ ] **Step 2: Run it.** Expected: FAIL (keys missing from the response).
- [ ] **Step 3: Implement** the DTO fields.
- [ ] **Step 4: Run it, then `bun run openapi`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: stack and base details on timeline events`.

### Task 5: The stack panel and its actions

**Files:**

- Create:
  - `apps/web/src/app/[username]/[repo]/pull/[number]/stack-panel.tsx`
  - `apps/web/src/app/[username]/[repo]/pull/[number]/stack-panel.test.tsx`
  - `apps/web/src/components/pull-requests/stack-actions.ts`
- Modify:
  - `apps/web/src/app/[username]/[repo]/pull/[number]/page.tsx` (load the stack, render the panel under `ReviewerEditor`)
  - `apps/web/src/lib/api/v1.d.ts` (`bun run generate`)

**Interfaces:**

- Consumes the Task 2 routes and `PullRequestDTO.stack`.
- Produces server actions in `stack-actions.ts`, built with `actionClient` and `callApi` like `components/pull-requests/actions.ts`:
  - `createStack({ username, repo, numbers: number[] })`
  - `addToStack({ username, repo, stackNumber: number, numbers: number[] })`
  - `unstack({ username, repo, stackNumber: number })`
  - Each revalidates the pull request path and surfaces the API's message as `serverError`.
- `StackPanel` props: `{ username, repo, current: number, stack: components['schemas']['StackDTO'], canWrite: boolean, candidates: { number: number; title: string }[] }`.

- [ ] **Step 1: Write the failing component tests** (same style as `review-bar.test.tsx`):
  - Rows render in position order with the current entry marked, merged entries muted, and draft and closed entries labelled.
  - Without `canWrite`, no "Add a request" and no "Unstack".
  - With `canWrite`, "Add a request" lists `candidates`, and "Unstack" is shown.
- [ ] **Step 2: Run them.** `cd apps/web && bun test src/app/[username]/[repo]/pull/[number]/stack-panel.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement** the actions and panel. The page loads `GET …/stacks/{number}` only when `pull.data.stack` is set. `candidates` are open, unstacked requests in the repository whose base is the stack's top head, read from the pulls list; the API stays the judge, so a refused add shows its 422 message in a toast and refreshes.
- [ ] **Step 4: Run the tests, then `bun run check-types`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): the stack panel, and adding to and unstacking a stack`.

### Task 6: The merge panel names the group

**Files:**

- Modify:
  - `apps/web/src/app/[username]/[repo]/pull/[number]/merge-panel.tsx` (reads `requirements.stack`)
  - `apps/web/src/app/[username]/[repo]/pull/[number]/page.tsx` (passes it through; already passes `requirements`)
- Create: `apps/web/src/app/[username]/[repo]/pull/[number]/merge-panel.test.tsx`

**Interfaces:**

- Consumes `MergeRequirementsDTO.stack`. `MergePanel`'s props do not change: the stack section arrives inside `requirements`.
- The merge button is disabled when any `includes[].blockers` is non-empty or `groupViolations` is non-empty. `groupBypassed` joins the existing bypass flow.

- [ ] **Step 1: Write the failing component tests:**
  - With `includes` of #1 and #2, the panel says it also merges them and links both.
  - A `draft` blocker disables Merge and names the entry and the reason. `closed` and `not_rebased` do the same.
  - A group violation disables Merge and shows its message once.
  - A merged request shows no stack line, and an unstacked one is unchanged.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Reuse the panel's existing blocking and bypass rows for group violations, so they read like any other requirement.
- [ ] **Step 4: Run them, then `bun run check-types` and `bun test` in `apps/web`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): the merge panel names what a stacked merge includes`.

### Task 7: The list badge, timeline events and "Stack with…"

**Files:**

- Modify:
  - `apps/web/src/app/[username]/[repo]/pulls/page.tsx` (badge from `pull.stack`)
  - `apps/web/src/components/issues/timeline.tsx` (render `added_to_stack`, `removed_from_stack`, `base_ref_changed`)
  - `apps/web/src/app/[username]/[repo]/pull/[number]/page.tsx` ("Stack with…" for an unstacked request)
- Test: `apps/web/src/components/issues/timeline.test.tsx`

**Interfaces:**

- Consumes `PullRequestDTO.stack`, `IssueEventDetailsDTO.stackNumber/from/to`, and the Task 5 `createStack` action.
- "Stack with…" lists open, unstacked requests whose base is this request's head, and is offered only to a writer on an unstacked open request. It calls `createStack` with this request first, then the chosen ones in chain order.

- [ ] **Step 1: Write the failing test** for the timeline: each of the three events renders its text ("added this to stack #1", "removed this from stack #1", "changed the base from `a` to `main`") with the actor.
- [ ] **Step 2: Run it.** Expected: FAIL.
- [ ] **Step 3: Implement** the timeline cases, the badge ("2 of 3", linked to the request's stack panel), and "Stack with…".
- [ ] **Step 4: Run `bun test` and `bun run check-types` in `apps/web`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): stack badge, stack events in the timeline, and starting a stack from a request`.

### Task 8: Decision record and docs

**Files:**

- Modify:
  - `docs/0045-stacks-are-rows-and-merge-as-one-push.md` (the last consequence names the web app as done, and says `merge-requirements` judges the group once)
  - the docs app's GitHub CLI page under `apps/docs`, if it lists what the web app does with stacks (otherwise skip)

- [ ] **Step 1: Edit 0045.** Replace "the web app comes in part 4" with a sentence saying the web app shows stacks, names the group in the merge panel, and that `merge-requirements` judges the group once with the merge's own judge.
- [ ] **Step 2: Run the full suites.** `bun run check-types && bun run lint && bun run test && bun run test:e2e` in `apps/api`, `bun run check-types && bun run lint && bun test` in `apps/web`, and `bunx biome format .` at the root. Expected: PASS, nothing left to format.
- [ ] **Step 3: Commit** with `docs: decision 0045 covers the web app`.
