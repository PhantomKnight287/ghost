import { Injectable } from '@nestjs/common';

import type { Readable } from 'node:stream';

import { S3Service } from '../../s3/s3.service.js';
import { isPullRef } from '../../../lib/git/refs/pull-refs.js';
import { isNotFound, statusOf } from '../../../lib/s3/s3.errors.js';
import {
  prefixed,
  type GitRequestBody,
} from '../../../lib/git/protocol/git-request-body.js';
import {
  decodeEntryHeader,
  decodeIndex,
  encodeIndex,
  ENTRY_CONTENT_TYPE,
  ENTRY_HEADER_PROBE_BYTES,
  entryHeaderLength,
  INDEX_CONTENT_TYPE,
} from '../../../lib/git/wal/wal-codec.js';
import {
  emptyIndex,
  type WalCheckpoint,
  type WalEntryHeader,
  type WalIndex,
} from '../../../lib/git/wal/wal.types.js';
import {
  RepositoryDeletedError,
  WalContentionError,
} from '../../../lib/git/wal/wal.errors.js';

// Each lost CAS is a push that committed in between; only a stream of pushes could outlast this, and the caller retries.
const MAX_TOMBSTONE_ATTEMPTS = 8;

export interface StoredIndex {
  index: WalIndex;
  etag: string;
}

@Injectable()
export class WalStoreService {
  constructor(private readonly s3: S3Service) {}

  indexKey(repoId: string) {
    return `repos/${repoId}/index`;
  }

  entryKey(repoId: string, ulid: string) {
    return `repos/${repoId}/entries/${ulid}.pack`;
  }

  /** Two runs over the same layers can pack different bytes, so the hash keeps one from overwriting what the index names. */
  checkpointKey(
    repoId: string,
    { seq, packSha }: WalCheckpoint,
    extension: 'pack' | 'idx',
  ) {
    return `repos/${repoId}/checkpoints/${seq}-${packSha.toString('hex')}.${extension}`;
  }

  // null when the repository has no index yet.
  async readIndex(repoId: string): Promise<StoredIndex | null> {
    const stored = await this.readStoredIndex(repoId);
    if (stored?.index.deleted) throw new RepositoryDeletedError();
    return stored;
  }

  private async readStoredIndex(repoId: string): Promise<StoredIndex | null> {
    try {
      const response = await this.s3.getObject({
        Bucket: this.s3.bucket,
        Key: this.indexKey(repoId),
      });
      const body = Buffer.from(await response.Body!.transformToByteArray());
      return { index: decodeIndex(body), etag: response.ETag! };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  /** Swaps the index for an empty one flagged deleted, so a push racing the delete loses its CAS and then reads the repository as gone. The tombstone is never removed: a push authorized just before the delete could otherwise recreate the index from nothing. */
  async tombstone(repoId: string) {
    for (let attempt = 0; attempt < MAX_TOMBSTONE_ATTEMPTS; attempt++) {
      const current = await this.readStoredIndex(repoId);
      if (current?.index.deleted) return;

      const next = {
        ...emptyIndex(),
        seq: (current?.index.seq ?? 0) + 1,
        deleted: true,
      };
      if (await this.casIndex(repoId, next, current?.etag ?? null)) return;
    }
    throw new WalContentionError(repoId);
  }

  /** Everything the log stored but its tombstone, which stops new entries from being committed and so has to be there first. */
  async purgeLog(repoId: string) {
    await this.s3.deleteUnder(`repos/${repoId}/`, [this.indexKey(repoId)]);
  }

  async deleteEntry(repoId: string, ulid: string) {
    await this.s3.deleteObject({
      Bucket: this.s3.bucket,
      Key: this.entryKey(repoId, ulid),
    });
  }

  /** Closes the body however the upload ends. `putStream` cannot: some of its bodies are requests, which have to outlive a failed upload for their client to be answered. */
  private async upload(input: Parameters<S3Service['putStream']>[0]) {
    try {
      await this.s3.putStream(input);
    } finally {
      input.Body.destroy();
    }
  }

  /** The pack first, so an idx is never there without the pack it describes. */
  async putCheckpoint(
    repoId: string,
    checkpoint: WalCheckpoint,
    files: { pack: GitRequestBody; idx: GitRequestBody },
  ) {
    for (const extension of ['pack', 'idx'] as const) {
      await this.upload({
        Key: this.checkpointKey(repoId, checkpoint, extension),
        Body: files[extension].open(),
        ContentLength: files[extension].size,
      });
    }
  }

  async openCheckpoint(
    repoId: string,
    checkpoint: WalCheckpoint,
    extension: 'pack' | 'idx',
    signal?: AbortSignal,
  ): Promise<Readable> {
    const response = await this.s3.getObject(
      {
        Bucket: this.s3.bucket,
        Key: this.checkpointKey(repoId, checkpoint, extension),
      },
      { abortSignal: signal },
    );
    return response.Body as Readable;
  }

  async deleteCheckpoint(repoId: string, checkpoint: WalCheckpoint) {
    await Promise.all(
      (['pack', 'idx'] as const).map((extension) =>
        this.s3.deleteObject({
          Bucket: this.s3.bucket,
          Key: this.checkpointKey(repoId, checkpoint, extension),
        }),
      ),
    );
  }

  async hasCheckpoint(repoId: string, checkpoint: WalCheckpoint) {
    try {
      await Promise.all(
        (['pack', 'idx'] as const).map((extension) =>
          this.s3.headObject({
            Bucket: this.s3.bucket,
            Key: this.checkpointKey(repoId, checkpoint, extension),
          }),
        ),
      );
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /** Up to a thousand, which is every one there is unless nothing has been swept for years. */
  async listCheckpointObjects(repoId: string) {
    const { Contents = [] } = await this.s3.listObjectsV2({
      Bucket: this.s3.bucket,
      Prefix: `repos/${repoId}/checkpoints/`,
    });
    return Contents.map(({ Key, LastModified }) => ({
      key: Key!,
      storedAt: LastModified!,
    }));
  }

  async deleteCheckpointObjects(keys: string[]) {
    await Promise.all(
      keys.map((Key) => this.s3.deleteObject({ Bucket: this.s3.bucket, Key })),
    );
  }

  /** Every repository with something in storage, the deleted ones included, which have no row to be found by. */
  async *repositoryIds() {
    let ContinuationToken: string | undefined;
    do {
      const listed = await this.s3.listObjectsV2({
        Bucket: this.s3.bucket,
        Prefix: 'repos/',
        Delimiter: '/',
        ContinuationToken,
      });
      for (const { Prefix } of listed.CommonPrefixes ?? [])
        yield Prefix!.slice('repos/'.length, -1);
      ContinuationToken = listed.NextContinuationToken;
    } while (ContinuationToken);
  }

  /** The checkpoint the copy may name: null when the source lost its objects, since the layers alone still open the copy. */
  private async copyCheckpoint(
    fromRepoId: string,
    checkpoint: WalCheckpoint,
    toRepoId: string,
  ) {
    try {
      for (const extension of ['pack', 'idx'] as const) {
        await this.s3.copyObject({
          Bucket: this.s3.bucket,
          Key: this.checkpointKey(toRepoId, checkpoint, extension),
          CopySource: `${this.s3.bucket}/${this.checkpointKey(fromRepoId, checkpoint, extension)}`,
        });
      }
      return checkpoint;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  /** Copies the log `index` describes to a new id: the packs first, then the index that names them, so a fork is never pointed at objects that have not landed yet. Layers are immutable once written, so this needs no lock. */
  async copyLog(fromRepoId: string, index: WalIndex, toRepoId: string) {
    for (const layer of index.layers) {
      await this.s3.copyObject({
        Bucket: this.s3.bucket,
        Key: this.entryKey(toRepoId, layer.ulid),
        CopySource: `${this.s3.bucket}/${this.entryKey(fromRepoId, layer.ulid)}`,
      });
    }
    const checkpoint =
      index.checkpoint &&
      (await this.copyCheckpoint(fromRepoId, index.checkpoint, toRepoId));

    // A fork starts with the parent's branches and tags, not its pull requests: those refs belong to the repository the requests were opened against.
    await this.casIndex(
      toRepoId,
      {
        ...index,
        checkpoint,
        refs: new Map([...index.refs].filter(([ref]) => !isPullRef(ref))),
      },
      null,
    );
  }

  /** The commit point of a push. A null etag means create-if-absent. Returns false when another writer won the race. */
  async casIndex(
    repoId: string,
    next: WalIndex,
    etag: string | null,
  ): Promise<boolean> {
    try {
      await this.s3.putObject({
        Bucket: this.s3.bucket,
        Key: this.indexKey(repoId),
        Body: encodeIndex(next),
        ContentType: INDEX_CONTENT_TYPE,
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
      });
      return true;
    } catch (error) {
      const status = statusOf(error);
      if (status === 412 || status === 409) return false;
      throw error;
    }
  }

  /** ContentLength is mandatory: the body is a stream, so the SDK cannot measure it, and concatenating header and pack in memory is exactly what a large push cannot afford. */
  async putEntry(
    repoId: string,
    ulid: string,
    header: Buffer,
    pack: GitRequestBody,
    packStart = 0,
  ): Promise<void> {
    await this.upload({
      Key: this.entryKey(repoId, ulid),
      Body: prefixed(header, pack, packStart),
      ContentLength: header.length + (pack.size - packStart),
      ContentType: ENTRY_CONTENT_TYPE,
    });
  }

  async readEntryHeader(
    repoId: string,
    ulid: string,
  ): Promise<WalEntryHeader | null> {
    try {
      return decodeEntryHeader(await this.readEntryHeaderBytes(repoId, ulid))
        .header;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  /** One ranged GET for an ordinary header; a header past the probe, from a push of thousands of refs, takes a second one sized to fit. */
  private async readEntryHeaderBytes(repoId: string, ulid: string) {
    const read = async (length: number) => {
      const response = await this.s3.getObject({
        Bucket: this.s3.bucket,
        Key: this.entryKey(repoId, ulid),
        Range: `bytes=0-${length - 1}`,
      });
      return Buffer.from(await response.Body!.transformToByteArray());
    };

    const probe = await read(ENTRY_HEADER_PROBE_BYTES);
    const length = entryHeaderLength(probe);
    return length > probe.length ? read(length) : probe;
  }

  /** A ranged GET that skips the header, so the packfile never becomes a Buffer. */
  async openEntryPack(repoId: string, ulid: string): Promise<Readable> {
    const { packOffset } = decodeEntryHeader(
      await this.readEntryHeaderBytes(repoId, ulid),
    );

    const response = await this.s3.getObject({
      Bucket: this.s3.bucket,
      Key: this.entryKey(repoId, ulid),
      Range: `bytes=${packOffset}-`,
    });
    return response.Body as Readable;
  }
}

/** 412 lost the race outright, 409 collided with a concurrent conditional write. */
