# Stacked pull requests, part 1: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `gh stack` (github/gh-stack) works end to end against Ghost. That needs stacks, the Stacks REST API, `stack` on pull requests, base changes, `merge-async`, and the four GraphQL fields `gh stack` reads.

**Architecture:**

- Stacks are rows of their own (`pull_request_stack` and `pull_request_stack_entry`), with the domain rules in a `StacksService`.
- A stack merge builds each request's merge commit onto the previous one in the base cache. It then moves the base branch with one `commitPush` and records every request in one transaction.
- `merge-async` stores a row and runs that merge in the background, under a Postgres advisory lock. A `pending` row whose lock is free is settled from the requests' state.

**Tech Stack:** NestJS, Drizzle and Postgres (`packages/db`), vitest (`apps/api`: `bun run test` for unit tests, `bun run test:e2e` for e2e), git `merge-tree`, and `@nestjs/graphql` code-first.

**Spec:** `docs/superpowers/specs/2026-12-15-stacked-pull-requests-design.md`. Read it first. This plan only adds what the spec leaves to the builder.

## Global constraints

- Follow `docs/code-standards.md`:
  - No `to<Format>` reshaping helpers.
  - Each comment and each string is one line.
  - Comments say why.
  - Controllers and resolvers pass values through, and services decide.
  - Services throw `DomainError`s.
  - Pure functions, types and errors go under `lib/`, and only `@Injectable()` classes go under `services/`.
- The GitHub layer (`apps/api/src/github/**`) translates only ([0040](../../0040-github-compatibility-is-a-translation-layer.md)).
- The base repository is written only through `PushTransactionService.commitPush`. A stack merge calls it **once**.
- Columns are snake_case (Drizzle's casing does it). The migration is `packages/db/drizzle/0093_pull_request_stacks.sql`, generated with `bun run db:generate` from `packages/db`.
- REST version header `X-GitHub-Api-Version: 2026-03-10` is accepted. No route changes behaviour on it.
- GitHub field names are copied exactly. Where the docs and gh-stack's client disagree, gh-stack wins (`internal/github/github.go`, `merge_async.go`).
- Every new route is added to `openapi.spec.ts` and to the gh capture through `gh-capture.spec.ts`, the same way the neighbouring routes are.
- Commit after each task, with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review focus

1. **Racing writers:**
   - Two `add`s or `unstack`s on one stack: one gets 409, never a corrupted order.
   - A push to a head while its stack merges: the merge fails and nothing is marked merged.

   Tests: Task 3 (`add` while the stack row is held), and Task 7 (a head moved between build and commit).
2. **Squash and rebase stacks:** each merged upper request shows only its own diff afterwards (`closed_base_sha`). Test: Task 7 asserts that #2's files after a squash stack merge are only #2's files.
3. **A restart or a second instance mid-merge:** no row says `failed` while the requests merged. Test: Task 8 settles a `pending` row whose lock another connection holds, and the row must stay `pending`.
4. **A stack request closed, reopened or made a draft between submit and the background run:** the merge fails with a message and the base doesn't move. Test: Task 8.
5. **A push merges the bottom request (Ghost Sync's route):** the next request targets the stack base, and its pull refs are re-synced. Test: Task 5.

---

### Task 1: Schema and migration

**Files:**

- Create: `packages/db/src/schema/stacks.ts`
- Modify:
  - `packages/db/src/schema/index.ts` (export it)
  - `packages/db/src/schema/repository.ts` (add `lastStackNumber: integer().notNull().default(0)` next to `lastIssueNumber`)
  - `packages/db/src/schema/issues.ts` (`issueEventType` gains `"added_to_stack"`, `"removed_from_stack"` and `"base_ref_changed"`)
- Generate: `packages/db/drizzle/0093_pull_request_stacks.sql`

**Interfaces (produces):**

- `pullRequestStack`:
  - `id`: text pk, `$defaultFn(() => \`prs_${createId()}\`)`
  - `numericId`: bigint identity, unique, the same pattern as `pullRequestReview.numericId`
  - `repositoryId`: references `repository`, cascade
  - `number`: integer
  - `baseRef`: text
  - `createdById`: references `user`, set null
  - `createdAt`: timestamptz
  - unique index on `(repositoryId, number)`
- `pullRequestStackEntry`:
  - `stackId`: references the stack, cascade
  - `pullRequestId`: references `pullRequest`, cascade, **unique**
  - `position`: integer
  - unique index on `(stackId, position)`
- `pullRequestMergeRequest`:
  - `id`: uuid pk, `defaultRandom()`
  - `pullRequestId`: cascade
  - `stackId`: nullable, set null
  - `requesterId`
  - `status`: pgEnum `merge_request_status` (`pending`, `merged`, `failed`)
  - `mergeMethod`: the existing merge method enum or text
  - `mergeAction`: text
  - `expectedHeadSha`, `bypassRules` (boolean)
  - `sha` and `message`: nullable
  - `createdAt`, `updatedAt`
  - partial unique index on `pullRequestId` where `status = 'pending'`
- Issue event `details` shapes:
  - `added_to_stack` and `removed_from_stack`: `{ stackId: string; stackNumber: number }`
  - `base_ref_changed`: `{ from: string; to: string }`

- [ ] **Step 1: Write the tables and enum values as above.** The `issue_event` details type is wherever `head_ref_deleted`'s details are typed, so follow it.
- [ ] **Step 2: Generate the migration.** Run `cd packages/db && bun run db:generate`, then rename the generated file to `0093_pull_request_stacks.sql` and its journal tag. Expected: one SQL file with three `CREATE TABLE`s, one `ALTER TABLE repository ADD COLUMN last_stack_number`, and three `ALTER TYPE issue_event_type ADD VALUE`.
- [ ] **Step 3: Verify.** Run `bun run check-types` in `packages/db` and `apps/api`, then `bun run test:e2e -- pull-refs`, which runs the migrations in global setup. Expected: PASS.
- [ ] **Step 4: Commit** with `feat(db): pull request stacks, stack entries and async merge requests`.

### Task 2: Stack chain rules (pure)

**Files:**

- Create:
  - `apps/api/src/lib/pull-requests/stacks.ts`
  - `apps/api/src/lib/pull-requests/stacks.errors.ts`
  - `apps/api/src/lib/pull-requests/stacks.spec.ts`

**Interfaces (produces):**

```ts
export type ChainLink = {
  number: number;
  state: "open" | "closed" | "merged";
  baseRef: string;
  headRef: string;
  sameRepository: boolean;
  stacked: boolean;
};
/** Throws InvalidStackError naming the first broken rule; `below` is the current top when extending. */
export function assertChain(
  links: ChainLink[],
  below?: { headRef: string },
): void;
export class InvalidStackError extends DomainError {
  status = 422;
} // message is the GitHub-facing 422 text
export class StackBusyError extends DomainError {
  status = 409;
} // "The stack is being modified by another request"
export class StackLockedError extends DomainError {
  status = 422;
} // unstack with every entry merged or merging
export class StackedBaseChangeError extends DomainError {
  status = 422;
} // "Cannot change the base of a pull request in a stack"
export class StackedLegacyMergeError extends DomainError {
  status = 405;
} // "Stacked pull requests must be merged with PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async"
export class MergeQueueUnavailableError extends DomainError {
  status = 422;
} // "This repository has no merge queue"
```

- [ ] **Step 1: Write the failing tests** in `stacks.spec.ts`. Each case calls `assertChain` and expects `InvalidStackError` with these messages:

| Case                                                   | Message                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| 1 link and no `below`                                  | `A stack needs at least two pull requests`                            |
| Duplicate number                                       | `Pull request #2 appears twice`                                       |
| `state !== 'open'`                                     | `Pull request #2 is not open`                                         |
| `sameRepository: false`                                | `Pull request #2 comes from a fork; stacks must be in one repository` |
| `stacked: true`                                        | `Pull request #2 is already in a stack`                               |
| `links[1].baseRef !== links[0].headRef`                | `Pull request #3 must be based on a, the head of #2`                  |
| `below` given and `links[0].baseRef !== below.headRef` | Same message, naming `below`'s head                                   |

Valid chains of 2 and 3 links don't throw. A single valid link with `below` doesn't throw.

- [ ] **Step 2: Run them.** Run `cd apps/api && bun run test src/lib/pull-requests/stacks.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `assertChain` and the error classes.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: stack chain rules`.

### Task 3: StacksService and the Stacks REST API

**Files:**

- Create:
  - `apps/api/src/resources/pull-requests/stacks.service.ts`
  - `apps/api/src/github/rest/pulls/stacks.controller.ts`
  - `apps/api/src/github/rest/pulls/stacks.service.ts` (GitHub translation)
  - `apps/api/src/github/rest/pulls/dto/stack.dto.ts`
  - `apps/api/test/github-stacks.e2e-spec.ts`
- Modify: `pull-requests.module.ts`, `pulls.module.ts`, `github-rest.filter.ts` (add `InvalidStackError` and `StackLockedError` to `UNPROCESSABLE`, though their status is already 422, and keep `StackBusyError` at 409)

**Interfaces (produces), `StacksService`:**

```ts
create(p: { repositoryId: string; actorId: string; numbers: number[] }): Promise<StackRow>
add(p: { repositoryId: string; actorId: string; stackNumber: number; numbers: number[] }): Promise<StackRow>
unstack(p: { repositoryId: string; actorId: string; stackNumber: number }): Promise<StackRow | null>   // null = dissolved
get(p: { repositoryId: string; stackNumber: number }): Promise<StackRow>                               // NotFoundError 404
list(p: { repositoryId: string; pullRequestNumber?: number; page: number; perPage: number }): Promise<StackRow[]>
/** One query for a page of pull requests; key is pull request id. */
stackOf(pullRequestIds: string[]): Promise<Map<string, { id: number; number: number; size: number; position: number; baseRef: string }>>
/** Takes the stack row FOR UPDATE NOWAIT inside tx; StackBusyError on lock_not_available (SQLSTATE 55P03). */
lock(tx: Executor, stackId: string): Promise<void>
type StackRow = { id: string; numericId: number; number: number; baseRef: string; createdAt: Date; open: boolean; entries: { pullRequestId: string; position: number; number: number; title: string; state: 'open'|'closed'; merged: boolean; mergedAt: Date | null; draft: boolean; authorId: string; baseRef: string; headRef: string; baseSha: string; headSha: string; repositoryId: string; issueNodeKey: string; numericId: number }[] }
```
`open` = `entries.some((e) => !e.merged)`. `number` comes from `update repository set last_stack_number = last_stack_number + 1 … returning`, the same way issue numbers come from `lastIssueNumber`. Each entry added or removed records its `issue_event` in the same transaction. `unstack` skips merged entries, and entries that have a `pending` `pull_request_merge_request` row, whether on themselves or on an entry above them in the same stack.

**REST routes**, all under `repos/:owner/:repo/stacks`, with the `GithubRestFilter` and the viewer decorators the pulls controller uses:

| Route                                                                      | Answers                                                                                       |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `GET` (`pull_request`, `per_page` ≤ 100 default 30, `page`, `Link` header) | 200 "Minimal"                                                                                 |
| `POST` `{ pull_requests: number[] }`                                       | 201                                                                                           |
| `GET :stack_number`                                                        | 200                                                                                           |
| `POST :stack_number/add`                                                   | 200                                                                                           |
| `POST :stack_number/unstack`                                               | 200, or `@HttpCode(204)` with no body when dissolved (set with `@Res({ passthrough: true })`) |

Reads need `pull_requests: read`; writes need write access (`this.github.writable`). Shapes follow the spec's "Stack REST shapes" section, built in the GitHub translation service from `StackRow` where it's returned. Entry `id` is the pull request's numeric REST id, and `node_id` uses `encodeNodeId('PullRequest', …)` as pulls do. The stack's own `node_id` needs a new `PullRequestStack: 'PRS'` prefix in `lib/github/node-id.ts`.

- [ ] **Step 1: Write the failing e2e tests** in `github-stacks.e2e-spec.ts`. Set it up like `merge-methods.e2e-spec.ts`: three branches `a ← b ← c` and requests #1 (`main…a`), #2 (`a…b`), #3 (`b…c`). Call the API with a token on the `/api/v3` routes, the way `github-pulls.e2e-spec.ts` does.
  - `POST /stacks {pull_requests:[1,2]}` → 201:
    - `number: 1`, `base.ref: 'main'`, `open: true`
    - `pull_requests.map(p => p.number)` equals `[1,2]`
    - `pull_requests[1].base.ref === 'a'`
  - The same call again → 422, message `Pull request #1 is already in a stack`.
  - `POST /stacks {pull_requests:[1,3]}` → 422.
  - `POST /stacks/1/add {pull_requests:[3]}` → 200 with 3 entries.
  - `GET /stacks?pull_request=3` → one stack whose entries carry exactly `number`, `state`, `draft`, `merged_at` and `head`.
  - `GET /stacks/1` → equals the add response.
  - `GET /stacks/9` → 404 `Not Found`.
  - `add` while another connection holds `select … for update` on the stack row → 409.
  - `POST /stacks/1/unstack` → 204, and then `GET /stacks/1` → 404.
  - **Unstack with merged entries.** A new stack #1, #2, with #1 merged through Ghost's merge route: `unstack` → 200 with only #1 left.
  - **Nothing left to remove.** `unstack` again → 422 (`StackLockedError`).
  - **A pending merge.** Insert a `pending` `pull_request_merge_request` row on #2 of a new stack: `unstack` leaves #2 in the stack.
  - The timeline of #2 has `added_to_stack` then `removed_from_stack`, both with `details.stackNumber: 1`.
  - Unauthenticated `POST` → 401 or 404, matching what pulls answers.
- [ ] **Step 2: Run them.** Run `cd apps/api && bun run test:e2e test/github-stacks.e2e-spec.ts`. Expected: FAIL (404s).
- [ ] **Step 3: Implement** the service, controller, DTOs and translation.
- [ ] **Step 4: Run again.** Expected: PASS. Also run `bun run test src/github/openapi.spec.ts` after adding the routes there. Expected: PASS.
- [ ] **Step 5: Commit** with `feat: stacks and the Stacks REST API`.

### Task 4: `stack` on the pull request resource, and base changes

**Files:**

- Modify:
  - `apps/api/src/github/rest/pulls/pulls.service.ts` (`detailed` and the list add `stack`, and `updatePull` drops the "cannot change the base" refusal)
  - `apps/api/src/github/rest/pulls/dto/pull.dto.ts` (`stack` property, and the `base` description)
  - `apps/api/src/resources/pull-requests/pull-requests.service.ts` (`updatePullRequest` accepts `base`)
  - Ghost's own update DTO under `resources/pull-requests/dto`
- Create: `apps/api/test/pull-request-base.e2e-spec.ts`

**Interfaces:**

- Consumes `StacksService.stackOf`. Produces `PullRequestsService.changeBase(p: PullRequestRef & { requesterId: string; base: string }): Promise<void>`, which `updatePullRequest` calls when `base` differs.
- `changeBase` refuses with:
  - `StackedBaseChangeError` when the request is in a stack
  - `PullRequestNotOpenError` when it isn't open
  - `BranchNotFoundError` when the branch is missing from the base repository
  - an `InvalidStackError`-style 422 `The base branch cannot be the head branch` when base equals head
  - the existing duplicate error from create (`pull-requests.service.ts` ~239) for a duplicate
- In one transaction it updates `pullRequest.baseRef`, inserts `base_ref_changed {from,to}` and publishes `issue.edited`. After the commit it calls `pullRefs.syncInBackground(pullRequestId)`.
- REST `stack` is `{ id, number, size, position, base: { ref, sha } } | null`, where `base.sha` is the tip of `refs/heads/<baseRef>` resolved once per distinct ref per response.

- [ ] **Step 1: Write the failing e2e tests.**
  - `PATCH /api/v3/repos/o/r/pulls/2 {base:'main'}` on an unstacked #2 → 200 with `base.ref: 'main'`, and the timeline has `base_ref_changed` with `{from:'a', to:'main'}`. `GET …/pulls/2/files` then lists #1's files too, which shows the range was recomputed.
  - `base: 'missing'` → 422.
  - `base` equal to the head → 422.
  - On a closed request → 422.
  - With #1 and #2 stacked, `PATCH …/pulls/2 {base:'main'}` → 422 `Cannot change the base of a pull request in a stack`.
  - `GET …/pulls/2` has `stack` with `{ number: 1, size: 2, position: 2, base: { ref: 'main', sha: <main tip> } }`. `GET …/pulls` has `stack: null` on an unstacked request.
- [ ] **Step 2: Run them.** Run `bun run test:e2e test/pull-request-base.e2e-spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them**, plus `test/github-pulls.e2e-spec.ts` and `test/gh-cli.e2e-spec.ts`. Expected: PASS. `gh pr edit --base` now works, so add that case to `gh-cli.e2e-spec.ts`.
- [ ] **Step 5: Commit** with `feat: change a pull request's base, and stack on the pull request resource`.

### Task 5: Advance the stack whenever its bottom merges

**Files:**

- Create: `apps/api/src/lib/pull-requests/advance-stack.ts`
- Modify:
  - `apps/api/src/lib/pull-requests/close-pull-request.ts`
  - the callers of `closePullRequest` (`services/pull-requests/pull-request-pushes.service.ts`, `resources/pull-requests/pull-requests.service.ts`, `resources/issues/issues.service.ts`), so they sync the retargeted request's refs after the commit
- Test: `apps/api/test/pull-requests-merged-by-push.e2e-spec.ts` (add cases)

**Interfaces (produces):**

```ts
/** When the merged request is its stack's lowest unmerged entry and its base is the stack's base, retargets the next unmerged entry to the stack base and records base_ref_changed (actor null = Ghost). Returns the retargeted pull request id. */
export async function advanceStack(
  tx: Executor,
  p: { pullRequestId: string },
): Promise<string | null>;
```
`closePullRequest` returns `{ ...row, retargeted: string | null }` and calls `advanceStack` when `closing.state === 'merged'`. Callers pass `retargeted` to `pullRefs.syncInBackground` after their transaction commits.

- [ ] **Step 1: Write the failing e2e tests** in `pull-requests-merged-by-push.e2e-spec.ts`:
  - **Bottom merged by a push.** Stack #1 (`main…a`) and #2 (`a…b`). Push `a` merged into `main`. Expected:
    - #1 merged
    - `GET …/pulls/2` gives `base.ref === 'main'`
    - #2's timeline has `base_ref_changed {from:'a', to:'main'}` with a null actor
    - #2's files are only its own
  - **Folded into the request below.** Stack #1, #2 and #3. Push `b` merged into branch `a`. Expected: #2 merged, #3's base is still `b`, #1's base is still `main`, and the stack still lists 3 entries.
- [ ] **Step 2: Run them.** Expected: FAIL (#2's base is still `a`).
- [ ] **Step 3: Implement `advanceStack`, and thread `retargeted` through.**
- [ ] **Step 4: Run them, plus `test/pull-request-deleted-head.e2e-spec.ts`.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: a stack's next request targets the stack base once the bottom merges, by any route`.

### Task 6: Factor the merge steps out of `PullRequestsService`

`mergePullRequest` (`pull-requests.service.ts` ~798–1018) builds the merge, judges it, packs it, commits it and records it, using the private `commitMerge`, `rebase`, `judgeMerge` and `squashMessage`. The stack merge needs the same steps per request.

**Files:**

- Create: `apps/api/src/services/pull-requests/merge-builder.service.ts`
- Modify:
  - `pull-requests.service.ts` (`mergePullRequest` uses it, and the moved privates are deleted)
  - the module wiring

**Interfaces (produces), `MergeBuilderService`:**

```ts
/** Builds the merge commit of `git`'s head onto `onto` (default git.baseSha). `mergeBase` overrides the computed one: the head of the entry directly below, for an upper stack entry. */
build(git: LiveComparison, p: { method: MergeMethod; onto?: string; mergeBase?: string; title?: string; message?: string; committer: { name: string; email: string } }): Promise<string>
judge(git: LiveComparison, p: { requesterId: string; method: MergeMethod; mergeCommitSha: string }): Promise<{ verdict: Verdict }>
```
Export `LiveComparison` from where `openLive` lives, so the builder can type it. `rebase` passes `from: mergeBase ?? git.mergeBase` and `onto`. `commitMerge` passes `mergeBase` to `mergeTree` (which already takes it, `lib/git/merge/merge.ts:27`). The squash message lists `mergeBase..head`.

- [ ] **Step 1: Run the current merge suites** to get a green baseline: `bun run test:e2e test/merge-methods.e2e-spec.ts test/pull-request-rules.e2e-spec.ts test/rulesets-enforcement.e2e-spec.ts`. Expected: PASS.
- [ ] **Step 2: Move the code** without changing behaviour.
- [ ] **Step 3: Run the same suites, plus `bun run check-types`.** Expected: PASS, unchanged.
- [ ] **Step 4: Commit** with `refactor: merge building and judging as their own service`.

### Task 7: Merge a stack group as one push

**Files:**

- Create:
  - `apps/api/src/resources/pull-requests/stack-merge.service.ts`
  - `apps/api/test/stack-merge.e2e-spec.ts`

**Interfaces:**

- Consumes `MergeBuilderService`, `StacksService.lock`, `advanceStack` and `PushTransactionService.commitPush`.
- Produces:
```ts
/** The request and every unmerged entry below it, bottom first; a request not in a stack is a group of one. Throws PullRequestNotOpenError / PullRequestDraftError / NothingToMergeError naming the request at fault. */
group(p: PullRequestRef & { requesterId: string }): Promise<{ stackId: string | null; members: { pullRequestId: string; number: number; headSha: string; belowHeadSha: string | null }[] }>
/** Builds, judges, commits and records the group. Returns the target request's merge commit. */
mergeGroup(p: PullRequestRef & { requesterId: string; method: MergeMethod; title?: string; message?: string; expectedHeadSha?: string; bypassRules?: boolean; compat?: boolean }): Promise<{ mergeCommitSha: string }>
```

**Algorithm** (the spec's "background merge", spelled out where the signatures leave a choice):

```
tip = stack base tip; group = group(...)
for m in group.members (bottom first):
  git = openLive(m) with baseSha = tip
  sha = builder.build(git, { method, onto: tip, mergeBase: m === first ? undefined : m.belowHeadSha, ... })
  verdict = builder.judge(git, { mergeCommitSha: sha, ... })   // any violation → throw; the whole group fails
  record (m, sha); tip = sha
pack objects reachable from tip and every member head, excluding the old base tip and pulled heads (as mergePullRequest does)
tx:
  stacks.lock(tx, stackId)
  lock every member row FOR UPDATE in position order; each still open, not draft, headSha unchanged, else throw
  commitPush once: refs/heads/<stack base> old tip → tip (transitions from the combined verdicts)
  each member: state merged, mergeCommitSha its sha, headSha, mergedAt, closed_base_sha = belowHeadSha (upper members only), merged event via closeIssue
  advanceStack(tx, { pullRequestId: last member })
after commit: per member the same follow-up as mergePullRequest (references, closeReferenced when the base is default, afterPush, syncInBackground), and syncInBackground(retargeted)
```
`title` and `message` apply to the target request only. Lower members use their defaults.

- [ ] **Step 1: Write the failing e2e tests.** For each method (`merge`, `squash`, `rebase`), with stack #1, #2 and #3 (each changing a different file, and #2 also editing #1's file):
  - `mergeGroup` on #3 merges all three.
  - `main`'s tree equals the tree you get from merging #1, #2 and #3 one after another with the existing single merge in a twin repository.
  - Each request is `merged`, with its own `mergeCommitSha`.
  - `GET …/pulls/2/files` lists only #2's own files.
  - The push log has **one** new entry (count the `repository` log rows, as `pull-refs.e2e-spec.ts` does).

  Also:
  - `mergeGroup` on #2 merges #1 and #2, and #3's base becomes `main`.
  - A ruleset requiring one approval, with only #1 approved, fails the whole group: nothing merges and `main` doesn't move.
  - Moving #1's head between build and commit: inject this by pushing to `a` from the test right after `group()` resolves, using a spy on `StacksService.lock`. Expected: an error, and nothing merged.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them, plus Task 6's suites.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat: merge a stack bottom up as one push`.

### Task 8: `merge-async`, settling orphaned merges, and the legacy refusal

**Files:**

- Create:
  - `apps/api/src/resources/pull-requests/merge-requests.service.ts`
  - `apps/api/src/github/rest/pulls/merge-async.controller.ts`
  - `apps/api/src/github/rest/pulls/dto/merge-async.dto.ts`
  - `apps/api/test/github-merge-async.e2e-spec.ts`
- Modify:
  - `github/rest/pulls/pulls.service.ts` (legacy `PUT …/merge` refuses stacked requests)
  - the GraphQL `mergePullRequest` in `pull-request-mutations.service.ts` (same refusal)
  - `resources/pull-requests/pull-requests.controller.ts` `@Post(':number/merge')`: a stacked request goes to `StackMergeService.mergeGroup` and waits

**Interfaces (produces), `MergeRequestsService`:**

```ts
submit(p: PullRequestRef & { requesterId: string; method?: MergeMethod; action: 'default'|'direct_merge'|'merge_queue'; sha?: string; title?: string; message?: string; bypassRules?: boolean }):
  Promise<{ accepted: boolean; result: MergeResult }>      // accepted=false → 200 (already merged)
read(p: PullRequestRef & { uuid: string }): Promise<MergeResult>   // NotFoundError after 24h since updatedAt
settleOrphans(): Promise<void>                                      // called from onApplicationBootstrap
type MergeResult =
  | { status: 'pending'; details: { message: string; uuid: string; merge_method: MergeMethod; merge_action: string; expected_head_sha: string; bypass_rules: boolean } }
  | { status: 'merged'; details: { message: string; sha: string } }
  | { status: 'failed'; details: { message: string } }
```
The `details` keys are GitHub's snake_case, because this is the value the route returns and gh-stack reads it as is.

**`submit`:**

- `action === 'merge_queue'` → `MergeQueueUnavailableError`.
- Already merged → `{accepted:false, status merged, sha}`.
- Then `group()`, which surfaces 400s through a `MergeNotReadyError` (status 400) wrapping the group's errors.
- `sha` mismatch → the existing head-mismatch error (409).
- Insert the row. A unique violation on the pending index, or a pending row on any member of the stack, → `MergeAlreadyRequestedError` (409).
- Prune rows older than 24h.
- Start the run with `void this.run(id)`.

**`run(id)`:**

- Take a dedicated pool client (`this.pool.connect()`, or whatever the database module exposes) and call `select pg_try_advisory_lock(hashtextextended(id, 0))`. If that returns false, exit, because another instance owns the merge.
- Call `mergeGroup`, then update the row to `merged`/`sha`, or to `failed` with the error's message.
- `pg_advisory_unlock`, then release the client in `finally`.

**`settleOrphans` and `read`** on a `pending` row: try the same advisory lock. If they get it, the owner is gone, so set `merged` (with the target's `mergeCommitSha`) if the target is merged, otherwise `failed` with `The merge was interrupted; try again.`, then unlock. If they can't get it, leave the row as it is.

**Routes:**

- `PUT repos/:owner/:repo/pulls/:number/merge-async`: 202 when `accepted`, otherwise 200. The body is `MergeResult`.
- `GET repos/:owner/:repo/pulls/:number/merge-async/:uuid`: 200.
- Both need write access.

- [ ] **Step 1: Write the failing e2e tests.**
  - Stack #1, #2: `PUT …/pulls/2/merge-async {merge_method:'squash', merge_action:'default'}` → 202, with `status: 'pending'`, a `details.uuid`, and `details.expected_head_sha` equal to #2's head. Polling `GET …/merge-async/<uuid>` until it isn't `pending` (at most 50 tries, 100ms apart) gives `merged` with a `details.sha` equal to `main`'s tip.
  - Again on #2 → 200 `merged`.
  - `merge_action: 'merge_queue'` → 422.
  - A draft member → 400.
  - A second `PUT` while one is pending, with a `mergeGroup` spy that waits on a promise the test resolves → 409.
  - `sha: 'deadbeef…'` → 409.
  - **Orphan, owner gone.** Insert a `pending` row by hand for an unmerged request and call `settleOrphans()`. Expected: `failed` with `The merge was interrupted; try again.`
  - **Orphan, owner alive.** Insert a `pending` row, hold `pg_advisory_lock(hashtextextended(id,0))` on a separate client, and call `settleOrphans()`. Expected: still `pending`.
  - **Changed after submit.** Mark #1 as a draft after submit but before the run, using the same spy. Expected: `failed`, and `main` unchanged.
  - Legacy `PUT …/pulls/2/merge` on a stacked request → 405, with the message from `StackedLegacyMergeError`.
  - GraphQL `mergePullRequest` on it → an error with the same message.
  - Ghost's own `POST /api/repositories/:u/:r/pulls/2/merge` → 200, merging #1 and #2.
  - An unknown uuid → 404.
- [ ] **Step 2: Run them.** Run `bun run test:e2e test/github-merge-async.e2e-spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them**, plus `github-pulls`, `merge-methods`, `github-graphql` and `openapi.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat: merge-async, with merges owned by an advisory lock and orphans settled`.

### Task 9: The GraphQL fields `gh stack` reads

**Files:**

- Modify:
  - `github/graphql/types/pull-request.type.ts` and `resolvers/pull-request/pull-request.resolver.ts` (`mergeQueueEntry`)
  - `types/repository.type.ts` and `resolvers/repository/repository.resolver.ts` (`mergeQueue(branch:)` and `viewerDefaultMergeMethod`)
  - `resolvers/git-object/git-object.resolver.ts`, or the `Ref` resolver if it's separate (`rules(first, after)`)
  - `resolvers/repository/repository-nodes.service.ts` (the rules that apply to a ref)
- Test:
  - `github/graphql/schema-conformance.spec.ts`
  - `test/github-graphql.e2e-spec.ts`

**Interfaces:**

- `mergeQueueEntry: MergeQueueEntry | null` and `mergeQueue(branch: String!): MergeQueue | null` always resolve `null`. Add `MergeQueue` and `MergeQueueEntry` object types with `id: ID!` only if schema conformance needs them; otherwise reuse a placeholder in `placeholders.type.ts`.
- `viewerDefaultMergeMethod: PullRequestMergeMethod!` is the first allowed of `MERGE`, `SQUASH`, `REBASE`.
- `Ref.rules(first, after): RepositoryRuleConnection`: rules of the active rulesets whose conditions match `qualifiedName`. Use the matcher the push path already uses to decide which rulesets apply to a ref.

- [ ] **Step 1: Write the failing tests.**
  - In `github-graphql.e2e-spec.ts`, run gh-stack's own queries verbatim:
    - `FindPRForBranch`, `FindPRByNumber` and `FindPRDetailsForBranch`, with `mergeQueueEntry` and `autoMergeRequest`
    - `RepoMergeConfig`
    - `BaseBranchMergeQueue`, against a repository with a ruleset on `main` that has a `pull_request` rule

    Expected: no errors, `mergeQueue: null`, `mergeQueueEntry: null`, `viewerDefaultMergeMethod: 'MERGE'`, and `ref.rules.nodes` contains `{ type: 'PULL_REQUEST' }`.
  - Schema conformance lists the new fields with GitHub's types.
- [ ] **Step 2: Run them.** Run `bun run test:e2e test/github-graphql.e2e-spec.ts && bun run test src/github/graphql/schema-conformance.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(graphql): the merge queue, default merge method and ref rules fields gh stack reads`.

### Task 10: `gh stack` end to end, the decision record, and the docs

**Files:**

- Create:
  - `apps/api/test/gh-stack.e2e-spec.ts`
  - `docs/0045-stacks-are-rows-and-merge-as-one-push.md`
- Modify:
  - `docs/README.md` (list 0045)
  - `docs/0043-closed-pull-requests-keep-their-range.md` (one line pointing at 0045 for `closed_base_sha` on merged stack entries)
  - `docs/0044-…` (one line: base deletion still closes until part 2)
  - the docs app's GitHub CLI page (`apps/docs`), which gets a "Stacked pull requests" section listing what works and that merge queue and auto-merge don't exist on Ghost

- [ ] **Step 1: Write the e2e test.** Use `describe.skipIf(!hasBackends || !GH_E2E_HOST || !hasGhStack)`, where `hasGhStack` is `gh extension list` containing `gh-stack`. Run `gh` through `runGh` from `test/gh.ts`:
  - `gh stack init` with three branches, then `gh stack submit` → three requests and one stack (`GET /stacks`).
  - `gh stack view` exits 0 and lists all three.
  - `gh stack merge` on the second request (non-interactive, with the merge method flag) → #1 and #2 merged, and #3's base is `main`.
  - `gh stack unstack` → `GET /stacks` is empty of open stacks.
- [ ] **Step 2: Run it** where `gh-stack` is installed: `gh extension install github/gh-stack && GH_E2E_HOST=… bun run test:e2e test/gh-stack.e2e-spec.ts`. Expected: PASS. If gh-stack calls anything Ghost doesn't serve, the failure names the route. Add it to the task that owns that area, then rerun.
- [ ] **Step 3: Write 0045** in the format of 0044 (Status, Decision, Why, Consequences). It covers the points listed in the spec's "Decision record" section.
- [ ] **Step 4: Run the full suites.** Run `bun run check-types && bun run lint && bun run test && bun run test:e2e` in `apps/api`, and `bunx biome format .` at the root. Expected: PASS, with nothing left to format.
- [ ] **Step 5: Commit** with `test: gh stack end to end against Ghost; docs: decision 0045`.
