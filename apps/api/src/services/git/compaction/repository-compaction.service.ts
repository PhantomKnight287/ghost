import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { Injectable } from '@nestjs/common';

import { runGit, runGitStream } from '../../../lib/git/exec/run-git.js';
import { fileBody } from '../../../lib/git/protocol/git-request-body.js';
import {
  casBackoff,
  MAX_CAS_ATTEMPTS,
} from '../../../lib/git/wal/cas-retry.js';
import { ulidTime } from '../../../lib/git/wal/ulid.js';
import {
  CheckpointDamagedError,
  CheckpointTooLargeError,
  RepositoryDeletedError,
  WalContentionError,
} from '../../../lib/git/wal/wal.errors.js';
import {
  applyTransitions,
  type WalCheckpoint,
  type WalIndex,
  type WalLayer,
} from '../../../lib/git/wal/wal.types.js';
import { PUT_OBJECT_MAX_BYTES } from '../../../lib/s3/s3.limits.js';
import { withTempDir } from '../../../lib/temp-dir.js';
import { WalStoreService } from '../wal/wal-store.service.js';

/** Younger layers may belong to a push still retrying its swap, or to a pull ref write still inside its grace. */
const SETTLED_AFTER_MS = 60 * 60 * 1000;
/** Long past any upload still under way, whose checkpoint no index names yet, and any cache still opening from one just replaced. */
const SWEPT_AFTER_MS = 24 * 60 * 60 * 1000;

export interface CompactionReport {
  /** The last sequence the checkpoint covers. */
  seq: number;
  layers: number;
  layerBytes: number;
  checkpointBytes: number;
}

/** Builds checkpoints: one pack in place of the many layers an empty cache would replay (0048). The layers stay, and only checkpoints are ever deleted, so nothing here can lose data. */
@Injectable()
export class RepositoryCompactionService {
  constructor(private readonly store: WalStoreService) {}

  /** Null when there is nothing to do, or when the log changed so that the new checkpoint no longer applies. Throws, leaving the index alone, when the log does not replay cleanly. */
  async compact(
    repositoryId: string,
    { minLayers, dryRun }: { minLayers: number; dryRun: boolean },
  ): Promise<CompactionReport | null> {
    const index = (await this.readIndex(repositoryId))?.index;
    if (!index) return null;
    const settled = index.layers.findIndex(
      ({ ulid }) => ulidTime(ulid) > Date.now() - SETTLED_AFTER_MS,
    );
    const layers =
      settled === -1 ? index.layers : index.layers.slice(0, settled);
    const seq = index.compactedThroughSeq + layers.length;
    // One whose objects are gone opens nothing, so it counts as none and is built again.
    const lost =
      index.checkpoint &&
      !(await this.store.hasCheckpoint(repositoryId, index.checkpoint))
        ? index.checkpoint
        : null;
    const coveredSeq = lost ? 0 : (index.checkpoint?.seq ?? 0);
    if (seq - coveredSeq < minLayers) return null;
    const layerBytes = layers.reduce((total, { size }) => total + size, 0);
    if (layerBytes === 0) return null;
    // The pack is rarely larger than its layers, so this is known before anything is fetched.
    if (layerBytes > PUT_OBJECT_MAX_BYTES) throw new CheckpointTooLargeError();

    // Never the cache, which holds objects the log never received (0034).
    return withTempDir('ghost-compact-', async (scratch) => {
      await runGit({ args: ['init', '--quiet', '--bare'], gitDir: scratch });
      const base = await this.pack(repositoryId, layers, scratch);
      const packPath = `${base}.pack`;
      const idxPath = `${base}.idx`;
      const checkpointBytes = (await stat(packPath)).size;
      const report = {
        seq,
        layers: layers.length,
        layerBytes,
        checkpointBytes,
      };
      if (dryRun) return report;

      const hash = createHash('sha256');
      await pipeline(createReadStream(packPath), hash);
      const checkpoint = { seq, packSha: hash.digest() };
      let named = false;
      try {
        await this.store.putCheckpoint(repositoryId, checkpoint, {
          pack: fileBody(packPath, checkpointBytes),
          idx: fileBody(idxPath, (await stat(idxPath)).size),
        });
        named = await this.swap(repositoryId, (current) => {
          const superseded =
            (current.checkpoint?.seq ?? 0) < seq ||
            (lost && current.checkpoint?.packSha.equals(lost.packSha));
          const applies =
            superseded &&
            // A repair can replace a layer in place, and then this pack holds the old bytes.
            layers.every(
              ({ ulid, size }, i) =>
                current.layers[i]?.ulid === ulid &&
                current.layers[i].size === size,
            );
          return applies ? { ...current, checkpoint } : null;
        });
        return named ? report : null;
      } finally {
        if (!named) await this.discard(repositoryId, checkpoint);
      }
    });
  }

  /** Removes a checkpoint that did not make it into the index: the repository may have been deleted, and nothing would purge it again. One the index names after all stays, as when another run packed the very same bytes. */
  private async discard(repositoryId: string, checkpoint: WalCheckpoint) {
    const index = (await this.readIndex(repositoryId))?.index;
    if (index?.checkpoint?.packSha.equals(checkpoint.packSha)) return;
    await this.store.deleteCheckpoint(repositoryId, checkpoint);
  }

  /** Puts the index back to version 1, which code from before checkpoints can read. False when it named none. */
  async revert(repositoryId: string) {
    let removed: WalCheckpoint | null = null;
    const swapped = await this.swap(repositoryId, (current) => {
      removed = current.checkpoint;
      return removed ? { ...current, checkpoint: null } : null;
    });
    if (swapped) await this.store.deleteCheckpoint(repositoryId, removed!);
    return swapped;
  }

  /** Deletes the checkpoint objects no index names: those a newer checkpoint replaced, and those of a compaction that died before naming them, whose repository may be deleted by now. Returns how many. */
  async sweep(repositoryId: string) {
    const objects = await this.store.listCheckpointObjects(repositoryId);
    const old = objects.filter(
      ({ storedAt }) => storedAt.getTime() < Date.now() - SWEPT_AFTER_MS,
    );
    if (old.length === 0) return 0;
    const checkpoint = (await this.readIndex(repositoryId))?.index.checkpoint;
    const named = checkpoint
      ? (['pack', 'idx'] as const).map((extension) =>
          this.store.checkpointKey(repositoryId, checkpoint, extension),
        )
      : [];
    const stale = old
      .map(({ key }) => key)
      .filter((key) => !named.includes(key));
    await this.store.deleteCheckpointObjects(stale);
    return stale.length;
  }

  /** Replays `layers` into `scratch` and packs all of it, returning the pack's path without its extension. */
  private async pack(
    repositoryId: string,
    layers: WalLayer[],
    scratch: string,
  ) {
    let refs = new Map<string, Buffer>();
    for (const { ulid, size } of layers) {
      // A layer a repair emptied may have no entry left to read.
      const header = await this.store.readEntryHeader(repositoryId, ulid);
      refs = applyTransitions(refs, header?.transitions ?? []);
      if (size === 0) continue;
      await runGit({
        args: ['index-pack', '--fix-thin', '--stdin'],
        gitDir: scratch,
        input: await this.store.openEntryPack(repositoryId, ulid),
      });
    }

    // Numbered, since names that never coexisted in the log could collide here; `repack` finds better deltas for what a ref reaches.
    const oids = new Set([...refs.values()].map((oid) => oid.toString('hex')));
    await runGit({
      args: ['update-ref', '--stdin'],
      gitDir: scratch,
      input: Buffer.from(
        [...oids]
          .map((oid, i) => `create refs/checkpoint/${i} ${oid}\n`)
          .join(''),
      ),
    });

    const before = await objectsDigest(scratch);
    // Walks everything the refs reach, and fails on a commit, tree or blob the layers lack. Unreachable objects are kept too: a later layer may be a delta against one.
    await runGit({
      args: [
        '-c',
        'repack.writeBitmaps=false',
        // Bounded, since a self-hosted instance runs this inside the API's container.
        '-c',
        'pack.threads=1',
        '-c',
        'pack.windowMemory=128m',
        '-c',
        'pack.deltaCacheSize=64m',
        'repack',
        '-a',
        '-d',
        '-q',
        '--keep-unreachable',
      ],
      gitDir: scratch,
    });
    const directory = path.join(scratch, 'objects', 'pack');
    const packs = (await readdir(directory)).filter((name) =>
      name.endsWith('.pack'),
    );
    if (packs.length !== 1 || (await objectsDigest(scratch)) !== before)
      throw new CheckpointDamagedError('repacking lost or split its objects');
    return path.join(directory, path.basename(packs[0], '.pack'));
  }

  /** Replaces the index with what `change` makes of it, trying again when a push gets in between. False when `change` declines or the repository is gone. */
  private async swap(
    repositoryId: string,
    change: (current: WalIndex) => WalIndex | null,
  ) {
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const stored = await this.readIndex(repositoryId);
      const next = stored && change(stored.index);
      if (!next) return false;
      if (await this.store.casIndex(repositoryId, next, stored.etag))
        return true;
      await casBackoff(attempt);
    }
    throw new WalContentionError(repositoryId);
  }

  private async readIndex(repositoryId: string) {
    try {
      return await this.store.readIndex(repositoryId);
    } catch (error) {
      if (error instanceof RepositoryDeletedError) return null;
      throw error;
    }
  }
}

/** Identifies the set of objects a repository holds, without keeping millions of names in memory. */
async function objectsDigest(gitDir: string) {
  const hash = createHash('sha256');
  for await (const chunk of runGitStream({
    args: ['cat-file', '--batch-all-objects', '--batch-check=%(objectname)'],
    gitDir,
  }))
    hash.update(chunk);
  return hash.digest('hex');
}
