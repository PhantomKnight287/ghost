# Stacked pull requests, part 2: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** As on GitHub, a push that deletes a stack's base retargets the stack to the default branch instead of closing its bottom request. Every request closed for a deleted base records `base_ref_deleted`. Stacks take their numbers from the issue sequence.

**Architecture:** `recordDeletions` in `PullRequestPushesService` gains one step. After the requests whose head went have closed, it calls a new `retargetDeletedStackBase` (under `lib/pull-requests`, next to `advanceStack`) once for each stack whose base was deleted. The base-deleted closes that follow already leave a retargeted request open (`onBase`). `StacksService.create` bumps `lastIssueNumber` instead of `lastStackNumber`.

**Tech Stack:** NestJS, Drizzle and Postgres (`packages/db`), vitest (`apps/api`: `bun run test` for unit tests, `bun run test:e2e` for e2e), Next.js web app (`apps/web`, `bun run test`).

**Spec:** `docs/superpowers/specs/2026-12-19-stacked-pull-requests-part-2-design.md`. Read it first, including its table of what GitHub does.

## Global constraints

- Follow `docs/code-standards.md`:
  - Each comment and each string is one line.
  - Comments say why.
  - Pure functions, types and errors go under `lib/`, and only `@Injectable()` classes go under `services/`.
- Lock order: base-branch locks (sorted), then the stack row, then each issue (`for no key update`), then its request (`for update`). This is the order `closePullRequest` and `advanceStack` use.
- Events go through `publishEvent` in the same transaction.
- Columns are snake_case. The migration is `packages/db/drizzle/0094_stack_base_deletion.sql`, generated with `bun run db:generate` from `packages/db`, then renamed along with its journal tag.
- After a DTO enum change, regenerate `apps/api/openapi.json` (`cd apps/api && bun run openapi`) and `apps/web/src/lib/api/v1.d.ts` (`cd apps/web && bun run generate`), and commit both.
- Commit after each task, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review focus

1. **A request opened after the push was received** on a branch restored since isn't retargeted, the same as `recordDeletions`' `receivedAt` rule. Test: Task 3, "leaves a request opened after the push alone". Insert it with `issue.createdAt` later than `receivedAt` by calling `recordPush` directly, as `pull-requests-merged-by-push.e2e-spec.ts` does for its received-at case, or by whatever that file already uses.
2. **The bottom was merged, and only then was the stack base deleted.** The open entry that `advanceStack` already moved onto the base is the one retargeted. The merged bottom is untouched. Test: Task 3.
3. **One push deletes the stack base and the default branch.** Nothing retargets, and the entries close with `base_ref_deleted`. Test: Task 3.
4. **The head of the request below is deleted in the same push as the stack base.** That request closes first (heads first), and the stack entry above it is judged on its own base. Covered by Task 3's "the trunk was an open request's head" case.
5. **An `add` or `unstack` on the stack while the retarget holds its row** answers 409 (`StackBusyError`, NOWAIT) and corrupts nothing. Existing locking covers this, and there's no new test.

---

### Task 1: Event types, the migration, and stacks numbered from the issue sequence

**Files:**

- Modify:
  - `packages/db/src/schema/issues.ts`: `issueEventType` gains `"base_ref_deleted"` and `"automatic_base_change_succeeded"` after `"base_ref_changed"`. Extend the comments on the enum and on `details` to say that `automatic_base_change_succeeded` records `{ from, to }`.
  - `packages/db/src/schema/repository.ts`: delete `lastStackNumber`.
  - `apps/api/src/resources/pull-requests/stacks.service.ts:85-92`: bump `lastIssueNumber`, and return it as `number`. Rewrite the comment above it to say that a stack takes the issue counter's next number, as on GitHub, so issue numbers skip it.
  - `apps/api/src/resources/issues/dto/issue.dto.ts`: none if the enum is taken from `schema.issueEventType.enumValues`; check line ~223.
  - `apps/api/test/github-stacks.e2e-spec.ts`, `apps/api/test/github-merge-async.e2e-spec.ts` (lines 295 and 595): use the stack number the create call returns, not `1`.
  - `docs/0045-stacks-are-rows-and-merge-as-one-push.md`: the Decision says `number` is taken from the repository's issue counter, as on GitHub, so it leaves a gap in issue numbers and never matches an issue or pull request opened since; existing stacks keep theirs.
- Generate: `packages/db/drizzle/0094_stack_base_deletion.sql` (two `ALTER TYPE issue_event_type ADD VALUE`, one `ALTER TABLE repository DROP COLUMN last_stack_number`), plus the regenerated `openapi.json` and `v1.d.ts`.

**Interfaces (produces):** the event types `base_ref_deleted` (no details, `commitSha` null) and `automatic_base_change_succeeded` (details `{ from: string; to: string }`).

- [ ] **Step 1: Write the failing test** in `github-stacks.e2e-spec.ts`, in `creates a stack from the bottom up`. Requests #1 to #3 exist in that setup, so read how many there are and expect the next one. The `url` matcher follows the same number.

```ts
expect(body.number).toBe(4);
// the next issue skips the stack's number
const issue = await post(`${repo}/issues`, { title: 'after' }).expect(201);
expect(issue.body.number).toBe(5);
```

- [ ] **Step 2: Run it.** Run `cd apps/api && bun run test:e2e test/github-stacks.e2e-spec.ts`. Expected: FAIL (`number` is 1).
- [ ] **Step 3: Implement** the schema change, the migration and the counter. Then fix the other assertions in the two specs that hard-code stack `1`.
- [ ] **Step 4: Run** `bun run check-types` in `packages/db` and `apps/api`, then `bun run test:e2e test/github-stacks.e2e-spec.ts test/github-merge-async.e2e-spec.ts test/stack-merge.e2e-spec.ts test/gh-stack.e2e-spec.ts`. Expected: PASS. `gh-stack` skips where the extension is missing.
- [ ] **Step 5: Commit** with `feat: stacks take their number from the issue sequence, and the base deletion event types`.

### Task 2: `base_ref_deleted` on a close for a deleted base

**Files:**

- Modify:
  - `apps/api/src/services/pull-requests/pull-request-pushes.service.ts`, `closeDeleted` (~151-221)
  - `apps/web/src/components/issues/common.ts` and `common.test.ts`
- Test: `apps/api/test/pull-request-deleted-head.e2e-spec.ts` (add a describe for deleted bases), or `pull-requests-merged-by-push.e2e-spec.ts` if the deleted-base cases already live there. Put them next to the existing base-deletion tests.

**Interfaces:** consumes Task 1's `base_ref_deleted`.

In `closeDeleted`, when `!headDeleted` and the request closed (`closed && closed !== RETARGETED`), insert `{ issueId, actorId: pushedBy, type: 'base_ref_deleted' }` with `createdAt: sql\`now() - interval '1 millisecond'\``, exactly as `head_ref_deleted` is inserted. A request whose head and base both went records only `head_ref_deleted`.

- [ ] **Step 1: Write the failing tests.**
  - **Unstacked, base deleted.** Requests `x` (into `main`) and `y` (into `x`). Push `--delete x`. Then `y` is closed, and its Ghost timeline's event types end with `['base_ref_deleted', 'closed']`, with `base_ref_deleted.actorUsername` the pusher.
  - **Head and base both deleted in one push.** `y`'s timeline has `head_ref_deleted` and no `base_ref_deleted`.
  - In `common.test.ts`: `described("base_ref_deleted")` is `"deleted the base branch"`, and `described("automatic_base_change_succeeded")` is `"changed the base branch automatically"`.
- [ ] **Step 2: Run them.** Run `bun run test:e2e <that spec>` in `apps/api`, and `bun run test src/components/issues/common.test.ts` in `apps/web`. Expected: FAIL.
- [ ] **Step 3: Implement** the insert and the two `case`s in `common.ts`.
- [ ] **Step 4: Run them, plus `test/pull-requests-merged-by-push.e2e-spec.ts`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: record base_ref_deleted when a deleted base closes a pull request`.

### Task 3: Retarget a stack whose base branch was deleted

**Files:**

- Create: `apps/api/src/lib/pull-requests/retarget-deleted-stack-base.ts`
- Modify:
  - `apps/api/src/services/pull-requests/pull-request-pushes.service.ts`, `recordDeletions`
  - `docs/0044-deleting-a-branch-closes-its-pull-requests.md`
  - `docs/0045-stacks-are-rows-and-merge-as-one-push.md`
- Test: `apps/api/test/stack-base-deletion.e2e-spec.ts`. Set it up like the `stacked` describe in `pull-requests-merged-by-push.e2e-spec.ts` (~530-620), reusing its `stacked`, `stack`, `baseOf`, `changed` and `settled` helpers. Copy them in, or move them to a shared test helper if one exists.

**Interfaces:**

- Consumes `BranchTip` and `lockBaseBranch` (from `advance-stack.ts` and `base-branch-lock.ts`), and Task 1's event types.
- Produces:

```ts
/** Retargets each open entry of the stack based on `deletedRef` (the stack's base) to the default branch, as GitHub does when a stack's base is deleted, and moves the stack's base with them; an entry whose head is the default branch, or whose head already has an open request into it, is left to close. Only entries opened by `receivedAt`. Returns the retargeted pull request ids, whose refs the caller syncs after the commit. */
export async function retargetDeletedStackBase(
  tx: Transaction,
  p: {
    stackId: string;
    deletedRef: string;
    defaultBranch: string;
    actorId: string | null;
    receivedAt: Date;
    branchTip: BranchTip;
  },
): Promise<string[]>;
```

**In the function:**

- Return `[]` when `deletedRef === defaultBranch`.
- Lock `[deletedRef, defaultBranch].sort()` with `lockBaseBranch`, then lock the stack row `for('update')`. Return `[]` if the stack is gone or its `baseRef !== deletedRef`. Return `[]` if `branchTip(repositoryId, defaultBranch, tx)` is null.
- Select the stack's entries joined to `pullRequest` and `issue`, where the request is `open`, `baseRef === deletedRef` and `issue.createdAt <= receivedAt`. Lock each one's issue, then its request, in position order. Re-check `state` and `baseRef` after the lock.
- Skip an entry whose `headRef === defaultBranch`. Otherwise run the base update in a savepoint, treating `23505` as "skip", the same savepoint and `pgErrorCode` pattern as `advanceStack`.
- For each retargeted entry:
  - Insert `base_ref_deleted` (`createdAt: now() - 1ms`).
  - Insert `automatic_base_change_succeeded` with `details: { from: deletedRef, to: defaultBranch }`.
  - Both use `actorId`.
  - `publishEvent` `issue.edited`.
- If any entry was retargeted, update `pullRequestStack.baseRef` to `defaultBranch`.

**In `recordDeletions`:** split today's single loop over `headsFirst` in three.
1. Close the requests whose head went.
2. Select the repository's `defaultBranch`, and the ids of stacks with `repositoryId` equal to the push's repository and `baseRef` in `deleted.keys()`. Call `retargetDeletedStackBase` for each in its own `this.db.transaction`. A failure is logged with `this.logger.warn` and leaves that stack's requests to close. After each commit, call `this.pullRefs.syncInBackground(id)` for every id returned.
3. Close the rest, unchanged.

The final close reads the request's base again under its lock (`onBase: true`), so a retargeted request stays open.

- [ ] **Step 1: Write the failing e2e tests**, one per row of the spec's table. Each checks state, `base.ref` (through `GET /api/v3/…/pulls/N`), the stack's `base.ref` (`GET /api/v3/…/stacks/N`) and the order of the timeline's event types.
  - **Plain trunk cut from a non-default branch.** Branches `dev` off `main`, `rel` off `dev`, then stack `a` (into `rel`) and `b` (into `a`). Push `--delete rel`. Expected:
    - `a` is open with `base.ref === 'main'`.
    - The stack's `base.ref` is `'main'`.
    - `b`'s base is still `'a'`.
    - `a`'s timeline ends with `['base_ref_deleted', 'automatic_base_change_succeeded']`, the second with `details: { from: 'rel', to: 'main' }` and `actorUsername` the pusher.
    - `changed(a)` sorted equals `['a.txt', 'dev.txt', 'rel.txt']`, which shows the pull refs were re-synced.
  - **Trunk was a merged request's head into a non-default branch.** `t` into `dev`, merged through Ghost's merge route, with stack `a` (into `t`) and `b` (into `a`). Push `--delete t`. Expected: `a` is based on `'main'`, not `'dev'`.
  - **Trunk was an open request's head.** `t` into `main` (open), with stack `a` (into `t`) and `b` (into `a`). Push `--delete t`. Expected: `t`'s request is closed with `head_ref_deleted`, and `a` is open on `'main'`.
  - **Unmerged middle head deleted.** Stack `a` (into `main`), `b` (into `a`), `c` (into `b`). Push `--delete b`. Expected:
    - `b` is closed with `head_ref_deleted`.
    - `c` is closed, with timeline events ending `['base_ref_deleted', 'closed']`.
    - `a` is open.
    - The stack still lists 3.
  - **Bottom merged, then trunk deleted** (Review focus 2). Stack `a` (into `rel`), `b` (into `a`). Push a merge of `a` into `rel`, so `b` moves to `rel`. Then push `--delete rel`. Expected: `b` is open on `'main'`, and `a` stays merged.
  - **Head is the default branch.** Stack `main` (into `rel`) and `n` (into `main`). Push `--delete rel`. Expected: the bottom is closed with `base_ref_deleted`, and the stack's `base.ref` is still `'rel'`.
  - **Duplicate.** An open request `a` (into `main`) beside stack `a` (into `rel`) and `b` (into `a`). Push `--delete rel`. Expected: the stacked `a` closes with `base_ref_deleted`.
  - **Default branch deleted in the same push** (Review focus 3). Make `dev` the default with Ghost's repository update route, stack `a` (into `rel`) and `b` (into `a`), then push `--delete rel --delete dev`. Expected: `a` is closed with `base_ref_deleted`.
  - **Leaves a request opened after the push alone** (Review focus 1).
- [ ] **Step 2: Run them.** Run `cd apps/api && bun run test:e2e test/stack-base-deletion.e2e-spec.ts`. Expected: FAIL (the bottoms close).
- [ ] **Step 3: Implement** `retargetDeletedStackBase` and the `recordDeletions` split.
- [ ] **Step 4: Update the decisions.**
  - **0044, Decision:** a push that deletes a stack's base retargets the stack's open requests on it to the default branch, recording `base_ref_deleted` and `automatic_base_change_succeeded`, as GitHub does. Every other request closed for a deleted base records `base_ref_deleted` first.
  - **0044, Why:** drop "Ghost cannot retarget a pull request".
  - **0044, Consequences:** replace the last bullet. A deleted unmerged stack entry still closes the entry above it, as on GitHub.
  - **0045, Consequences:** delete the "Deleting a base branch still closes…" bullet. Edit the last bullet so that it names part 3 and part 4 only.
- [ ] **Step 5: Run the full suites.** Run `bun run check-types && bun run lint && bun run test && bun run test:e2e` in `apps/api`, then `bun run test && bun run check-types` in `apps/web`, then `bunx biome format .` at the root. Expected: PASS, with nothing left to format.
- [ ] **Step 6: Commit** with `feat: a deleted stack base retargets the stack to the default branch, as GitHub does`.
