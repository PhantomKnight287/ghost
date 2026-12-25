# WAL checkpoints implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A node with an empty or stale cache opens a repository from one checkpoint pack plus the layers after it, instead of replaying every layer.

**Architecture:** Index format version 2 can name a checkpoint: one pack holding every object of layers 1 to N. The materializer installs it without `index-pack` and falls back to full replay when it cannot. A separate script builds checkpoints and swaps them into the index with the same compare-and-swap a push uses.

**Tech stack:** NestJS, TypeScript, git, S3, vitest.

**Spec:** [WAL compaction](../specs/2026-10-17-wal-compaction-design.md), step A only. Issue: Ghost #23. #133 is separate work.

## Global constraints

- Every layer stays in the index, `compactedThroughSeq` stays 0, and no entry is ever deleted.
- An index without a checkpoint is written as version 1, byte for byte as today. The entry format stays version 1.
- A checkpoint is an optimisation, never the truth: a missing or damaged one logs a warning and replays every layer.
- The compactor replays into an empty scratch repository, never the cache.
- Checkpoint bytes are not billed.
- `docs/code-standards.md` applies: one-line comments that say why, no reshaping helpers, no string concatenation for layout.
- After each task: `bun run check-types` and `bun run lint` in `apps/api`, and the task's own specs. Run independent checks side by side.
- Before a pull request: the whole API suite, the `complain` skill, and a `## Gaps` section.

## Pull requests

One stack, submitted with `gh stack`:

| PR                  | Tasks   | Effect when deployed                                           |
| ------------------- | ------- | -------------------------------------------------------------- |
| 1. Read checkpoints | 1 to 4  | None: nothing writes one                                       |
| 2. Compactor        | 5 and 6 | None until the script is run by hand                           |
| 3. Schedule         | 7       | Compacts every repository. Merged only after the rollout below |

PR 1 must be live before any checkpoint is written, because older code refuses a version 2 index.

## Review focus

1. **A damaged download.** The pack matches its hash but the `.idx` is truncated: git would then fail reads on a cache marked current. Expected: full replay. (Task 3)
2. **A fork of a repository whose checkpoint objects are missing.** Expected: the fork succeeds without a checkpoint. (Task 2)
3. **A repository deleted while it is being compacted.** Expected: nothing of it is left but the tombstone. (Task 5)
4. **A repair that rewrites old layers while they are being compacted.** Expected: the checkpoint is discarded. (Task 5)
5. **A cache part-way through the checkpointed layers.** Expected: the same objects and refs as a full replay. (Task 3)

---

### Task 1: The index can name a checkpoint

**Files:**

- Modify: `apps/api/src/lib/git/wal/wal.types.ts`, `apps/api/src/lib/git/wal/wal-codec.ts`
- Modify: `apps/api/src/services/git/wal/push-transaction.service.ts` (`commitIndex`)
- Modify: `apps/api/src/services/git/repair/repository-repair.service.ts` (`apply`)
- Modify: the specs that build a `WalIndex` literal, as the compiler finds them
- Test: `wal-codec.spec.ts`, `push-transaction.service.spec.ts`, `repository-repair.service.spec.ts`

**Interfaces:**

- Produces: `interface WalCheckpoint { seq: number; packSha: Buffer }` and `WalIndex.checkpoint: WalCheckpoint | null`. The field is required, so a writer that forgets it does not compile. `emptyIndex()` returns `checkpoint: null`, which is how the tombstone drops it.

- [ ] **Step 1: Write the failing codec tests**
  - `an index without a checkpoint keeps its version 1 bytes`: encode an index with one ref (`refs/heads/main`, oid `0xab` × 20), one layer (fixed ULID `01ARZ3NDEKTSV4RRFFQ69G5FAV`, sha `0x11` × 32, size 4096) and seq 1. Compare it with a hex literal captured from the encoder **before** changing it, and check byte 4 is `1`.
  - `round-trips a checkpoint`: `{ seq: 12, packSha: packSha(0x22) }` survives, byte 4 is `2`, and the buffer is exactly 40 bytes longer than without it.
  - `refuses a version it does not know`: set byte 4 to `3`; expect `WalCorruptError` with `unsupported index version 3`.
  - `refuses a version 2 index cut short`: drop the last byte; expect a throw.
- [ ] **Step 2: Run them.** `bunx vitest run src/lib/git/wal/wal-codec.spec.ts` in `apps/api`. Expected: the golden test passes, the checkpoint tests fail.
- [ ] **Step 3: Implement.** After the layers, version 2 appends `seq` as u64 and `packSha` as 32 raw bytes. Split `FORMAT_VERSION` so the entry format keeps its own constant at 1.
- [ ] **Step 4: Write the failing writer tests**
  - Push: `a push carries the checkpoint forward`. The stored index names `{ seq: 1, … }`, and `casIndex` receives the same checkpoint with the new layer appended.
  - Repair: `a repair that replaces a layer drops the checkpoint`, and `a repair that only drops a ref keeps it`.
- [ ] **Step 5: Implement.** `commitIndex` copies `index.checkpoint`. In `apply`, the swap that replaces layers sets `checkpoint: null`.
- [ ] **Step 6: Run the three specs and `check-types`.** Expected: pass.
- [ ] **Step 7: Commit.** `feat(wal): let the index name a checkpoint`

### Task 2: Store, copy and purge checkpoints

**Files:**

- Modify: `apps/api/src/services/git/wal/wal-store.service.ts`, `apps/api/src/lib/git/materializer/wal-store.fake.ts`
- Modify: `apps/api/src/resources/repositories/repositories.service.ts` (`erase`)
- Test: `wal-store.service.spec.ts`

**Interfaces:**

- Consumes: `WalCheckpoint`.
- Produces, on both the service and the fake:
  - `checkpointKey(repoId: string, checkpoint: WalCheckpoint, extension: 'pack' | 'idx'): string`, giving `repos/<repoId>/checkpoints/<seq>-<packSha hex>.<extension>`
  - `putCheckpoint(repoId: string, checkpoint: WalCheckpoint, files: { pack: GitRequestBody; idx: GitRequestBody }): Promise<void>`, pack first
  - `openCheckpoint(repoId: string, checkpoint: WalCheckpoint, extension: 'pack' | 'idx'): Promise<Readable>`, which throws the store's not-found error when absent
  - `deleteCheckpoint(repoId: string, checkpoint: WalCheckpoint): Promise<void>`
  - `purgeLog(repoId: string): Promise<void>`, replacing `purgeEntries`

- [ ] **Step 1: Write the failing tests**
  - `uploads the pack before its idx`: assert the order and keys of the `putObject` calls, each with its `ContentLength`.
  - `a fork copies the checkpoint before the index that names it`: both objects are copied, then the index is put, and it names the checkpoint.
  - `a fork of a log whose checkpoint is missing drops the checkpoint`: `copyObject` rejects with `NoSuchKey` for the checkpoint; the fork's index has `checkpoint: null` and every layer. Any other error still rejects.
  - `purging a log keeps the tombstone`: `deleteUnder` is called with `repos/<id>/` and keeps exactly `repos/<id>/index`.
- [ ] **Step 2: Run the spec.** Expected: fail.
- [ ] **Step 3: Implement** the service and the fake, and point `erase` at `purgeLog`.
- [ ] **Step 4: Run the spec, the repository specs and `check-types`.** Expected: pass.
- [ ] **Step 5: Commit.** `feat(wal): store, copy and purge checkpoints`

### Task 3: Open a repository from its checkpoint

**Files:**

- Create: `apps/api/src/lib/git/wal/install-checkpoint.ts`
- Modify: `apps/api/src/services/git/materializer/repository-materializer.service.ts` (`replay`)
- Test: `apps/api/src/lib/git/wal/install-checkpoint.spec.ts`, `repository-materializer.service.spec.ts`

**Interfaces:**

- Consumes: `openCheckpoint`, `WalIndex.checkpoint`.
- Produces: `installCheckpoint(options: { gitDir: string; packSha: Buffer; open: (extension: 'pack' | 'idx') => Promise<Readable> }): Promise<void>`. It throws `CheckpointDamagedError` (in `wal.errors.ts`) when the bytes are wrong, and leaves nothing behind in `objects/pack` on any failure.

**How it installs:** download both files in parallel to temporary names in `objects/pack`, hashing the pack with SHA-256 as it streams. Then check, in order:

1. The pack's SHA-256 is `packSha`.
2. The `.idx`'s last 20 bytes are the SHA-1 of everything before them.
3. The 20 bytes before those equal the pack's last 20 bytes, so the `.idx` belongs to this pack.

Rename to `pack-<those 20 bytes in hex>.pack`, then `.idx`. The `.idx` goes last because git finds packs by it.

- [ ] **Step 1: Write the failing install tests**, with real git and a pack from `git repack`:
  - `installs a pack git can read without indexing it`: `git cat-file -t <head>` prints `commit` in a repository that held nothing.
  - One test each for a changed pack byte, a truncated `.idx`, and the `.idx` of another pack: expect `CheckpointDamagedError` and an empty `objects/pack`.
- [ ] **Step 2: Run, watch it fail, implement, run again.** Expected: pass.
- [ ] **Step 3: Write the failing materializer tests.** Push four commits through the log, then set a checkpoint covering the first three with `casIndex`.
  - `opens an empty cache from the checkpoint and the layers after it`: `openEntryPack` is called only for layer 4, and refs and `rev-list --objects --all` match a cache built by full replay.
  - `a cache part-way through the checkpoint ends the same`: materialize at seq 2, add the rest, and compare in the same way.
  - `a cache past the checkpoint does not download it`: cached seq 3; `openCheckpoint` is not called.
  - `a missing checkpoint replays every layer` and `a damaged checkpoint replays every layer`: the result matches a full replay, and one warning names the repository and the reason.
- [ ] **Step 4: Implement in `replay`.** When `cachedSeq < checkpoint.seq`, install it and continue from `checkpoint.seq`; on any failure, warn and continue from `cachedSeq`. A network error also falls back, since the layers may still be readable. The log line gains `checkpoint <seq> installed in <ms>` when one was used.
- [ ] **Step 5: Run both specs.** Expected: pass.
- [ ] **Step 6: Commit.** `feat(wal): open a repository from its checkpoint`

### Task 4: Record the format

**Files:**

- Create: `docs/0048-a-checkpoint-is-an-optimisation-never-the-truth.md`
- Modify: `docs/0008-binary-log-format.md`, `docs/0011-deferred.md`, `docs/0012-forward-only-materialization.md`, `docs/0020-deletion-is-a-tombstone-then-a-purge.md`, `docs/README.md`
- Modify: `apps/learn/content/learn/storage/binary-format.mdx`, `the-log.mdx`, `deletion-repair-and-the-future.mdx`

- [ ] **Step 1: Write 0048**: what a checkpoint is, why layers stay, why the hash is in the name, why version 1 bytes are kept, and that code from before this change refuses a version 2 index, so a rollback past it needs `--revert` first.
- [ ] **Step 2: Update the rest** to match: the version 2 layout in 0008, checkpoints no longer deferred in 0011, the install step in 0012, and the wider purge in 0020.
- [ ] **Step 3: Commit, then open PR 1.** `docs: record checkpoints in the log format`

### Task 5: Build a checkpoint

**Files:**

- Create: `apps/api/src/services/git/compaction/repository-compaction.service.ts` and its `.spec.ts`

**Interfaces:**

- Consumes: `WalStoreService` from Task 2, `applyTransitions`, `runGit`, `withTempDir`, `fileBody`.
- Produces:
  - `compact(repositoryId: string, options: { minLayers: number; dryRun: boolean }): Promise<CompactionReport | null>`; null when there is nothing to do
  - `revert(repositoryId: string): Promise<boolean>`; false when there was no checkpoint
  - `interface CompactionReport { seq: number; layers: number; layerBytes: number; checkpointBytes: number }`

**Choosing N:** the end of the longest run of layers from the first in which every ULID is more than one hour old. Skip when N minus the current checkpoint's seq (0 without one) is below `minLayers`.

**Building:**

1. Replay layers 1 to N, skipping empty ones, into a scratch repository with `index-pack --fix-thin --stdin`.
2. Work out the refs at N by folding `applyTransitions` over the entry headers. Write each distinct oid as `refs/checkpoint/<i>`: synthetic names cannot collide, and refs give `repack` better deltas.
3. List every object with `cat-file --batch-all-objects`, run `git -c repack.writeBitmaps=false repack -a -d -q --keep-unreachable`, and list again.
4. Require one pack, identical lists, and a clean `rev-list --objects --quiet --stdin` over the refs. Otherwise throw, leaving the index alone.
5. Upload, then compare-and-swap the current index with only `checkpoint` changed. Retry a lost swap up to 8 times, with the push path's backoff.

- [ ] **Step 1: Write the failing tests**, with real git and the in-memory store:
  - `builds a checkpoint an empty cache opens from`: compact, then materialize a new cache and match a full replay.
  - `keeps objects no ref reaches`: a branch pushed and then deleted; its commit is in the checkpoint.
  - `leaves layers younger than an hour out`: N stops before the first young layer, even if older ULIDs follow it.
  - `does nothing below the threshold`: 19 layers with `minLayers: 20` gives null; 20 gives a report.
  - `changes only the checkpoint`: refs, layers, seq and `compactedThroughSeq` are unchanged.
  - `a push during compaction keeps both`: the first swap loses to a push; the final index has the new layer and the checkpoint.
  - `a repair during compaction discards the checkpoint`: a layer at or below N changes before the swap; the index has no checkpoint and the uploaded objects are deleted.
  - `a repository deleted during compaction leaves nothing`: the swap finds the tombstone, the uploaded objects are deleted, and it returns null.
  - `another compactor got there first`: a checkpoint at or past N appears; ours is deleted and it returns null.
  - `a log that does not replay is left alone`: a corrupt entry rejects and the index is unchanged.
  - `a dry run uploads nothing`: a full report, no `putCheckpoint`, no `casIndex`.
  - `revert restores version 1`: the checkpoint is null, and the encoded index equals the one before compaction.
- [ ] **Step 2: Run, watch them fail, implement, run again.** Expected: pass.
- [ ] **Step 3: Commit.** `feat(wal): build checkpoints`

### Task 6: The script

**Files:**

- Create: `apps/api/src/scripts/compact-repositories.ts`, shaped like `repair-repositories.ts`
- Modify: `.env.example`, `apps/docs/content/docs/self-hosting/configuration.mdx`, `apps/learn/content/learn/operations/configuration.mdx`, `apps/learn/content/learn/storage/deletion-repair-and-the-future.mdx`

**Interfaces:**

- Consumes: `compact`, `revert`.
- Usage: `node dist/scripts/compact-repositories.js [--dry-run | --revert] [<owner>/<slug>]`. Without a repository, either covers them all. `COMPACT_MIN_LAYERS` defaults to 20.

- [ ] **Step 1: Implement.** One repository at a time. A failure is reported and the run continues, exiting 1 at the end. Print one line per compacted repository with its seq, layer count and both sizes, then a summary.
- [ ] **Step 2: Check it against the local stack** (`compose.yaml`): push 20 commits to a repository, wait out or backdate the hour in a scratch copy of the log, then run the dry run, the real run, a clone with the cache removed, and `--revert`. Expected: the API log shows the checkpoint installed, and the clone passes `git fsck`.
- [ ] **Step 3: Document it**, with a daily host cron line for self-hosters.
- [ ] **Step 4: Commit, then open PR 2.** `feat(wal): compact repositories from a script`

### Task 7: The schedule

**Files:**

- Modify: `.railway/railway.ts`, `docs/deploy-railway.md`

- [ ] **Step 1: Add a `compact` service** on the API's Dockerfile, running the script daily, with only the database, S3 and `COMPACT_MIN_LAYERS` variables. Confirm the cron field's name in the installed `railway` package's types first.
- [ ] **Step 2: Commit, then open PR 3 as a draft.** `chore(railway): compact repositories every day`

## Rollout

Each step is the operator's, and changes production:

1. Deploy PR 1.
2. Deploy PR 2, run `--dry-run`, and read the sizes.
3. Compact `ghost/ghost` alone, open it with an empty cache, and compare the API log with October's 11,342 ms for 134 layers.
4. Merge PR 3.

To undo: stop the schedule, run `--revert`, which covers every repository and fork, and only then roll back code older than PR 1.

## Known gaps, for the pull requests

- **Superseded checkpoints are not deleted.** Each new one leaves the last in the bucket: about 16 MB a time for `ghost/ghost`, and at 11 to 18 layers a day, one roughly every day or two. Step C removes them.
- **A slightly stale cache downloads the whole checkpoint** even when replaying a few small layers would cost less.
