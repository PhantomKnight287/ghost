import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  access,
  mkdtemp,
  open as openFile,
  rename,
  rm,
} from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { CheckpointDamagedError } from './wal.errors.js';

const SHA1_BYTES = 20;

/** Puts a checkpoint's pack and idx into a repository as they are, which costs no `index-pack`. Both are checked first, since git trusts an idx it finds and a bad one would fail reads long after the open that installed it. */
export async function installCheckpoint({
  gitDir,
  packSha,
  open,
}: {
  gitDir: string;
  packSha: Buffer;
  /** Gives up when `signal` aborts, which is when the other file could not be had. */
  open: (extension: 'pack' | 'idx', signal: AbortSignal) => Promise<Readable>;
}) {
  const objects = path.join(gitDir, 'objects');
  // Beside `pack`, not in the system's temp directory: a rename is only atomic within one volume.
  const staging = await mkdtemp(path.join(objects, 'tmp_checkpoint-'));
  try {
    const pack = path.join(staging, 'pack');
    const idx = path.join(staging, 'idx');
    const packHash = createHash('sha256');
    const cancel = new AbortController();
    const save = async (
      extension: 'pack' | 'idx',
      file: string,
      onChunk?: (chunk: Buffer) => void,
    ) => {
      try {
        await pipeline(
          await open(extension, cancel.signal),
          async function* (chunks: AsyncIterable<Buffer>) {
            for await (const chunk of chunks) {
              onChunk?.(chunk);
              yield chunk;
            }
          },
          // Flushed to disk as `index-pack` does: the cache outlives a crash, and is trusted once it is marked current.
          createWriteStream(file, { flush: true }),
          { signal: cancel.signal },
        );
      } catch (error) {
        // Only the first reason is kept, so the download this stops does not hide what went wrong.
        cancel.abort(error);
      }
    };
    await Promise.all([
      save('pack', pack, (chunk) => packHash.update(chunk)),
      save('idx', idx),
    ]);
    cancel.signal.throwIfAborted();
    if (!packHash.digest().equals(packSha))
      throw new CheckpointDamagedError('the pack is not the one named');

    // An idx ends with its pack's checksum, then its own.
    const packEnd = await readEnd(pack, SHA1_BYTES);
    const idxEnd = await readEnd(idx, SHA1_BYTES * 2);
    const packChecksum = packEnd.bytes;
    const idxHash = createHash('sha1');
    await pipeline(
      createReadStream(idx, { end: idxEnd.size - SHA1_BYTES - 1 }),
      idxHash,
    );
    if (!idxHash.digest().equals(idxEnd.bytes.subarray(SHA1_BYTES)))
      throw new CheckpointDamagedError('the idx fails its own checksum');
    if (!idxEnd.bytes.subarray(0, SHA1_BYTES).equals(packChecksum))
      throw new CheckpointDamagedError('the idx describes another pack');

    const name = path.join(
      objects,
      'pack',
      `pack-${packChecksum.toString('hex')}`,
    );
    // The idx last: git finds a pack by its idx.
    const present = await access(`${name}.pack`).then(
      () => true,
      () => false,
    );
    await rename(pack, `${name}.pack`);
    await rename(idx, `${name}.idx`).catch(async (error: unknown) => {
      if (!present) await rm(`${name}.pack`, { force: true });
      throw error;
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function readEnd(file: string, length: number) {
  const handle = await openFile(file);
  try {
    const { size } = await handle.stat();
    if (size < length) throw new CheckpointDamagedError('a file is cut short');
    const { buffer } = await handle.read(
      Buffer.alloc(length),
      0,
      length,
      size - length,
    );
    return { size, bytes: buffer };
  } finally {
    await handle.close();
  }
}
