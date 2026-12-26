import { describe, expect, it, vi } from 'vitest';

import { text } from 'node:stream/consumers';
import type { Readable } from 'node:stream';

import { S3Service } from '../../s3/s3.service.js';
import {
  decodeIndex,
  ENTRY_CONTENT_TYPE,
  ENTRY_HEADER_PROBE_BYTES,
  encodeEntryHeader,
} from '../../../lib/git/wal/wal-codec.js';
import { bufferBody } from '../../../lib/git/protocol/git-request-body.js';
import { createUlid } from '../../../lib/git/wal/ulid.js';
import { emptyIndex, type WalIndex } from '../../../lib/git/wal/wal.types.js';
import { WalStoreService } from './wal-store.service.js';

/** Serves one stored object, honouring `Range: bytes=start-end` the way S3 does. */
function rangedS3(object: Buffer) {
  return {
    bucket: 'test',
    getObject: ({ Range }: { Range: string }) => {
      const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(Range)!;
      const slice = object.subarray(
        Number(start),
        end ? Number(end) + 1 : undefined,
      );
      return Promise.resolve({
        Body: Object.assign(
          (async function* () {
            yield slice;
          })(),
          { transformToByteArray: () => Promise.resolve(slice) },
        ),
      });
    },
  } as unknown as S3Service;
}

describe('WalStoreService', () => {
  it('reads an entry whose header is longer than the probe', async () => {
    const ulid = createUlid();
    const transitions = Array.from({ length: 2000 }, (_, i) => ({
      ref: `refs/heads/some/long/branch/name/${i}`,
      oldOid: Buffer.alloc(20, 0),
      newOid: Buffer.alloc(20, 1),
    }));
    const header = encodeEntryHeader({
      ulid,
      createdAt: 1_700_000_000_000,
      pushedBy: null,
      transitions,
    });
    expect(header.length).toBeGreaterThan(ENTRY_HEADER_PROBE_BYTES);
    const store = new WalStoreService(
      rangedS3(Buffer.concat([header, Buffer.from('PACKDATA')])),
    );

    const read = await store.readEntryHeader('repo', ulid);
    const pack = await store.openEntryPack('repo', ulid);

    expect(read?.transitions).toHaveLength(2000);
    expect(await text(pack as Readable)).toBe('PACKDATA');
  });

  it('uploads an entry through the stream upload, which ends when its pack breaks off', async () => {
    const putStream = vi.fn().mockResolvedValue(undefined);
    const store = new WalStoreService({ putStream } as unknown as S3Service);
    const ulid = createUlid();

    await store.putEntry(
      'repo',
      ulid,
      Buffer.from('HEADER'),
      bufferBody(Buffer.from('xxPACK')),
      2,
    );

    const [{ Body, ...input }] = putStream.mock.calls[0];
    expect(input).toEqual({
      Key: `repos/repo/entries/${ulid}.pack`,
      ContentLength: 10,
      ContentType: ENTRY_CONTENT_TYPE,
    });
    expect(await text(Body)).toBe('HEADERPACK');
  });

  describe('checkpoints', () => {
    const checkpoint = { seq: 3, packSha: Buffer.alloc(32, 0x22) };
    const checkpointKey = (repoId: string, extension: string) =>
      `repos/${repoId}/checkpoints/3-${'22'.repeat(32)}.${extension}`;
    const index: WalIndex = {
      ...emptyIndex(),
      seq: 3,
      layers: [
        { ulid: createUlid(), packSha: Buffer.alloc(32, 0x11), size: 10 },
      ],
      checkpoint,
    };

    /** Records writes in order; `copyObject` fails for keys matching `failing`. */
    function recordingS3(failing?: { key: RegExp; error: Error }) {
      const calls: { type: string; key: string; input: object }[] = [];
      return {
        calls,
        bucket: 'test',
        putObject: async (input: { Key: string }) => {
          calls.push({ type: 'put', key: input.Key, input });
        },
        putStream: async (input: { Key: string }) => {
          calls.push({ type: 'stream', key: input.Key, input });
        },
        getObject: vi.fn().mockResolvedValue({ Body: 'the pack' }),
        copyObject: async (input: { Key: string }) => {
          if (failing?.key.test(input.Key)) throw failing.error;
          calls.push({ type: 'copy', key: input.Key, input });
        },
        deleteUnder: vi.fn().mockResolvedValue(undefined),
      };
    }
    const storeOn = (s3: object) =>
      new WalStoreService(s3 as unknown as S3Service);

    it('uploads the pack before its idx', async () => {
      const s3 = recordingS3();

      await storeOn(s3).putCheckpoint('repo', checkpoint, {
        pack: bufferBody(Buffer.from('PACK')),
        idx: bufferBody(Buffer.from('INDEX')),
      });

      expect(s3.calls).toEqual([
        {
          type: 'stream',
          key: checkpointKey('repo', 'pack'),
          input: expect.objectContaining({ ContentLength: 4 }),
        },
        {
          type: 'stream',
          key: checkpointKey('repo', 'idx'),
          input: expect.objectContaining({ ContentLength: 5 }),
        },
      ]);
    });

    it('hands the signal on, so a download that never answers can be given up', async () => {
      const s3 = recordingS3();
      const { signal } = new AbortController();

      await storeOn(s3).openCheckpoint('repo', checkpoint, 'pack', signal);

      expect(s3.getObject).toHaveBeenCalledWith(
        { Bucket: 'test', Key: checkpointKey('repo', 'pack') },
        { abortSignal: signal },
      );
    });

    it('a fork copies the checkpoint before the index that names it', async () => {
      const s3 = recordingS3();

      await storeOn(s3).copyLog('parent', index, 'fork');

      const keys = s3.calls.map(({ key }) => key);
      expect(keys).toHaveLength(4);
      expect(keys).toEqual(
        expect.arrayContaining([
          checkpointKey('fork', 'pack'),
          checkpointKey('fork', 'idx'),
        ]),
      );
      expect(keys.at(-1)).toBe('repos/fork/index');
      const { Body } = s3.calls.at(-1)!.input as { Body: Buffer };
      expect(decodeIndex(Body).checkpoint).toEqual(checkpoint);
    });

    it('a fork of a log whose checkpoint is missing does without one', async () => {
      const s3 = recordingS3({
        key: /checkpoints/,
        error: Object.assign(new Error('gone'), { name: 'NoSuchKey' }),
      });

      await storeOn(s3).copyLog('parent', index, 'fork');

      const { Body } = s3.calls.at(-1)!.input as { Body: Buffer };
      expect(decodeIndex(Body)).toEqual({ ...index, checkpoint: null });
    });

    it('a fork fails when its checkpoint cannot be copied for another reason', async () => {
      const s3 = recordingS3({
        key: /checkpoints/,
        error: new Error('object storage is unavailable'),
      });

      await expect(
        storeOn(s3).copyLog('parent', index, 'fork'),
      ).rejects.toThrow('object storage is unavailable');
      expect(s3.calls.map(({ key }) => key)).not.toContain('repos/fork/index');
    });

    it('purging a log keeps only the tombstone', async () => {
      const s3 = recordingS3();

      await storeOn(s3).purgeLog('repo');

      expect(s3.deleteUnder).toHaveBeenCalledWith('repos/repo/', [
        'repos/repo/index',
      ]);
    });
  });
});
