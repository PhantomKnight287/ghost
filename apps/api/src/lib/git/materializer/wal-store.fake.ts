import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { buffer as readStream } from 'node:stream/consumers';

import {
  bufferBody,
  prefixed,
  type GitRequestBody,
} from '../protocol/git-request-body.js';
import { createUlid } from '../wal/ulid.js';
import {
  decodeEntryHeader,
  decodeIndex,
  encodeEntryHeader,
  encodeIndex,
} from '../wal/wal-codec.js';
import {
  applyTransitions,
  emptyIndex,
  type RefTransition,
  type WalCheckpoint,
  type WalIndex,
} from '../wal/wal.types.js';

/** In-memory stand-in for object storage that keeps the real codec and CAS semantics. */
export class InMemoryWalStore {
  private readonly objects = new Map<string, Buffer>();
  private readonly etags = new Map<string, string>();
  /** When each checkpoint object was written; a spec sets it back to age one. */
  readonly storedAt = new Map<string, Date>();
  private version = 0;

  /** Writes an entry with no check of any kind, as the log did before 0034, which is how a broken one comes to exist. */
  async append(
    repoId: string,
    transitions: RefTransition[],
    pack: Buffer,
    ulid = createUlid(),
  ) {
    const stored = await this.readIndex(repoId);
    const index = stored?.index ?? emptyIndex();
    await this.putEntry(
      repoId,
      ulid,
      encodeEntryHeader({
        ulid,
        createdAt: Date.now(),
        pushedBy: null,
        transitions,
      }),
      bufferBody(pack),
    );
    const packSha = createHash('sha256').update(pack).digest();
    await this.casIndex(
      repoId,
      {
        ...index,
        seq: index.seq + 1,
        refs: applyTransitions(index.refs, transitions),
        layers: [...index.layers, { ulid, packSha, size: pack.length }],
      },
      stored?.etag ?? null,
    );
  }

  async readIndex(repoId: string) {
    const key = this.indexKey(repoId);
    const stored = this.objects.get(key);
    if (!stored) return null;
    return { index: decodeIndex(stored), etag: this.etags.get(key)! };
  }

  async casIndex(repoId: string, next: WalIndex, etag: string | null) {
    const key = this.indexKey(repoId);
    const current = this.etags.get(key) ?? null;
    if (current !== etag) return false;

    this.objects.set(key, encodeIndex(next));
    this.etags.set(key, `"${++this.version}"`);
    return true;
  }

  async putEntry(
    repoId: string,
    ulid: string,
    header: Buffer,
    pack: GitRequestBody,
    packStart = 0,
  ) {
    this.objects.set(
      this.entryKey(repoId, ulid),
      await readStream(prefixed(header, pack, packStart)),
    );
  }

  async openEntryPack(repoId: string, ulid: string) {
    const stored = this.objects.get(this.entryKey(repoId, ulid));
    // the name the S3 SDK gives a missing key
    if (!stored) throw Object.assign(new Error(ulid), { name: 'NoSuchKey' });
    return Readable.from(stored.subarray(decodeEntryHeader(stored).packOffset));
  }

  async readEntryHeader(repoId: string, ulid: string) {
    const stored = this.objects.get(this.entryKey(repoId, ulid));
    return stored ? decodeEntryHeader(stored).header : null;
  }

  async putCheckpoint(
    repoId: string,
    checkpoint: WalCheckpoint,
    files: { pack: GitRequestBody; idx: GitRequestBody },
  ) {
    for (const extension of ['pack', 'idx'] as const) {
      const key = this.checkpointKey(repoId, checkpoint, extension);
      this.objects.set(key, await readStream(files[extension].open()));
      this.storedAt.set(key, new Date());
    }
  }

  async openCheckpoint(
    repoId: string,
    checkpoint: WalCheckpoint,
    extension: 'pack' | 'idx',
  ) {
    const key = this.checkpointKey(repoId, checkpoint, extension);
    const stored = this.objects.get(key);
    if (!stored) throw Object.assign(new Error(key), { name: 'NoSuchKey' });
    return Readable.from([stored]);
  }

  async deleteCheckpoint(repoId: string, checkpoint: WalCheckpoint) {
    for (const extension of ['pack', 'idx'] as const)
      this.objects.delete(this.checkpointKey(repoId, checkpoint, extension));
  }

  async hasCheckpoint(repoId: string, checkpoint: WalCheckpoint) {
    return (['pack', 'idx'] as const).every((extension) =>
      this.objects.has(this.checkpointKey(repoId, checkpoint, extension)),
    );
  }

  async listCheckpointObjects(repoId: string) {
    return [...this.objects.keys()]
      .filter((key) => key.startsWith(`repos/${repoId}/checkpoints/`))
      .map((key) => ({ key, storedAt: this.storedAt.get(key)! }));
  }

  async deleteCheckpointObjects(keys: string[]) {
    for (const key of keys) this.objects.delete(key);
  }

  checkpointKey(
    repoId: string,
    { seq, packSha }: WalCheckpoint,
    extension: 'pack' | 'idx',
  ) {
    return `repos/${repoId}/checkpoints/${seq}-${packSha.toString('hex')}.${extension}`;
  }

  private indexKey(repoId: string) {
    return `repos/${repoId}/index`;
  }

  private entryKey(repoId: string, ulid: string) {
    return `repos/${repoId}/entries/${ulid}.pack`;
  }
}
