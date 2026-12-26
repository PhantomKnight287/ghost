# 0048 — A checkpoint is an optimisation, never the truth

**Status:** adopted

## Decision

A **checkpoint** is one pack holding every object of layers 1 to N, with its `.idx`, at `repos/<repoId>/checkpoints/<N>-<sha256>.pack` and `.idx`. The index names the newest one. A cache behind N puts both files into `objects/pack` as they are and replays only the layers after N. A cache only a few small layers behind replays those instead, when that is less work than the download.

- **Every layer stays in the index**, and every entry in the bucket. A checkpoint that is missing or damaged logs a warning, and the layers are replayed as before.
- **The index is version 2 only when it names a checkpoint** ([0008](0008-binary-log-format.md)). Otherwise it keeps its exact version 1 bytes.
- **Both files are checked before git sees them:** the pack against the SHA-256 in the index, and the `.idx` against its own checksum and the pack's. Git trusts an `.idx` it finds, so a bad one would fail reads on a cache already marked current.
- **Every writer carries the checkpoint forward**, except where it stops being true. The tombstone drops it, and so does a repair that replaces an entry, because the checkpoint was built from the old bytes. A fork copies it, and does without one if the objects are gone.

## Why

Opening a layer costs two requests and an `index-pack`, whatever its size. In October 2026 that was about 83 ms, so `ghost/ghost` took 11 seconds to open into an empty cache at 134 layers, and grew by 11 to 18 layers a day. One pack and its `.idx` cost two downloads and no indexing.

The hash is in the name because two runs over the same layers can pack different bytes. Under a name made of N alone, a second run would overwrite the pack an index already describes by hash.

## Alternatives rejected

- **Trimming the layers a checkpoint covers, in the same step.** Pull ref accounting, storage billing, forks and repair read the full list, and the checkpoint would be the only copy of what it covers. The [design](superpowers/specs/2026-10-17-wal-compaction-design.md) does it later, one reader at a time.
- **Naming the checkpoint in an object of its own,** which code from before this change would ignore. Trimming needs the new index version anyway.

## Consequences

- Code from before this change refuses a version 2 index with `unsupported index version 2`, and so cannot open a compacted repository, or a fork of one. Run `compact-repositories.js --revert` before rolling back past it.
- A superseded checkpoint stays for a day, then the next run deletes it, as it does the objects of a run that died before naming them. It finds repositories in the bucket, because one deleted in that moment has no row and its purge has already run.
- A repository whose layers add up to more than 5 GiB gets no checkpoint: that is the most one upload, or a fork's copy, can carry.
- Checkpoints are not billed. They are derived from layers the owner already pays for.
