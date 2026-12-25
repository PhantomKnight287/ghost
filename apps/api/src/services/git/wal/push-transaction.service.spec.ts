import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../../../database/database.module.js';
import { PushTransactionService } from './push-transaction.service.js';
import { WalStoreService } from './wal-store.service.js';
import {
  NonFastForwardError,
  RepositoryDeletedError,
  UnreplayableRefError,
} from '../../../lib/git/wal/wal.errors.js';
import {
  ZERO_OID,
  emptyIndex,
  type RefTransition,
  type WalIndex,
} from '../../../lib/git/wal/wal.types.js';
import { Readable } from 'node:stream';

import {
  bufferBody,
  type GitRequestBody,
} from '../../../lib/git/protocol/git-request-body.js';

const oid = (byte: number) => Buffer.alloc(20, byte);
const PACK_OFFSET = 8;
const body = bufferBody(
  Buffer.concat([Buffer.from('00000000'), Buffer.from('PACKDATA')]),
);

function transition(oldByte: number, newByte: number): RefTransition {
  return { ref: 'refs/heads/main', oldOid: oid(oldByte), newOid: oid(newByte) };
}

describe('PushTransactionService', () => {
  let service: PushTransactionService;
  const store = {
    putEntry: vi.fn().mockResolvedValue(undefined),
    readIndex: vi.fn(),
    casIndex: vi.fn(),
    deleteEntry: vi.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PushTransactionService,
        { provide: WalStoreService, useValue: store },
        // Check suites are requested off the push's path and never fail it; their own spec covers them.
        { provide: DATABASE, useValue: {} },
      ],
    }).compile();

    service = module.get(PushTransactionService);
  });

  it('creates the index on a first push', async () => {
    store.readIndex.mockResolvedValue(null);
    store.casIndex.mockResolvedValue(true);

    const result = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [transition(0, 0xaa)],
      body,
      packOffset: PACK_OFFSET,
    });

    expect(result.seq).toBe(1);
    expect(store.casIndex).toHaveBeenCalledWith(
      'phantomknight287/ghost',
      expect.objectContaining({ seq: 1 }),
      null,
    );
  });

  it('uploads the pack once and reuses it across CAS retries', async () => {
    const first: WalIndex = {
      ...emptyIndex(),
      seq: 5,
      refs: new Map([['refs/heads/main', oid(0xaa)]]),
    };
    const second: WalIndex = { ...first, seq: 6 };
    store.readIndex
      .mockResolvedValueOnce({ index: first, etag: '"one"' })
      .mockResolvedValueOnce({ index: second, etag: '"two"' });
    store.casIndex.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const result = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [transition(0xaa, 0xbb)],
      body,
      packOffset: PACK_OFFSET,
    });

    expect(result.seq).toBe(7);
    expect(store.putEntry).toHaveBeenCalledTimes(1);
  });

  it('carries the checkpoint forward', async () => {
    const layer = {
      ulid: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      packSha: Buffer.alloc(32, 0x11),
      size: 4096,
    };
    const checkpoint = { seq: 1, packSha: Buffer.alloc(32, 0x22) };
    store.readIndex.mockResolvedValue({
      index: { ...emptyIndex(), seq: 1, layers: [layer], checkpoint },
      etag: '"one"',
    });
    store.casIndex.mockResolvedValue(true);

    const { ulid } = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [transition(0, 0xaa)],
      body,
      packOffset: PACK_OFFSET,
    });

    const next: WalIndex = store.casIndex.mock.calls[0][1];
    expect(next.checkpoint).toEqual(checkpoint);
    expect(next.layers).toEqual([layer, expect.objectContaining({ ulid })]);
  });

  it('hashes a packfile larger than the 2 GiB Buffer ceiling', async () => {
    store.readIndex.mockResolvedValue(null);
    store.casIndex.mockResolvedValue(true);

    const chunk = Buffer.alloc(1024 * 1024, 0x5a);
    const chunks = 2200; // 2.15 GiB - past INT_MAX, where Hash.update throws
    const huge: GitRequestBody = {
      size: chunk.length * chunks,
      open: () =>
        Readable.from(
          (function* () {
            for (let i = 0; i < chunks; i++) yield chunk;
          })(),
        ),
    };

    const result = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [transition(0, 0xaa)],
      body: huge,
      packOffset: 0,
    });

    expect(result.seq).toBe(1);
    expect(store.casIndex.mock.calls[0][1].layers[0].size).toBe(huge.size);
  }, 120_000);

  it('refuses a ref name git would refuse before uploading anything', async () => {
    await expect(
      service.commitPush({
        actor: 'system',
        repoId: 'phantomknight287/ghost',
        transitions: [
          { ref: 'refs/heads/a..b', oldOid: ZERO_OID, newOid: oid(0xaa) },
        ],
        body,
        packOffset: PACK_OFFSET,
      }),
    ).rejects.toBeInstanceOf(UnreplayableRefError);
    expect(store.putEntry).not.toHaveBeenCalled();
  });

  it('refuses a branch that would sit under another, checked against the live index, and drops its entry', async () => {
    store.readIndex.mockResolvedValue({
      index: {
        ...emptyIndex(),
        seq: 2,
        refs: new Map([['refs/heads/a', oid(0xaa)]]),
      },
      etag: '"two"',
    });

    for (const ref of ['refs/heads/a/b', 'refs/heads/a/b/c']) {
      await expect(
        service.commitPush({
          actor: 'system',
          repoId: 'phantomknight287/ghost',
          transitions: [{ ref, oldOid: ZERO_OID, newOid: oid(0xbb) }],
          body,
          packOffset: PACK_OFFSET,
        }),
      ).rejects.toThrow('conflicts with refs/heads/a');
    }
    expect(store.casIndex).not.toHaveBeenCalled();
    expect(store.deleteEntry).toHaveBeenCalledTimes(2);
  });

  it('refuses a branch that would sit above another', async () => {
    store.readIndex.mockResolvedValue({
      index: {
        ...emptyIndex(),
        seq: 2,
        refs: new Map([['refs/heads/a/b', oid(0xaa)]]),
      },
      etag: '"two"',
    });

    await expect(
      service.commitPush({
        actor: 'system',
        repoId: 'phantomknight287/ghost',
        transitions: [
          { ref: 'refs/heads/a', oldOid: ZERO_OID, newOid: oid(0xbb) },
        ],
        body,
        packOffset: PACK_OFFSET,
      }),
    ).rejects.toThrow('conflicts with refs/heads/a/b');
  });

  it('lets one push replace a branch with one beneath its name', async () => {
    store.readIndex.mockResolvedValue({
      index: {
        ...emptyIndex(),
        seq: 2,
        refs: new Map([['refs/heads/a', oid(0xaa)]]),
      },
      etag: '"two"',
    });
    store.casIndex.mockResolvedValue(true);

    const result = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [
        { ref: 'refs/heads/a', oldOid: oid(0xaa), newOid: ZERO_OID },
        { ref: 'refs/heads/a/b', oldOid: ZERO_OID, newOid: oid(0xbb) },
      ],
      body,
      packOffset: PACK_OFFSET,
    });
    expect(result.seq).toBe(3);
  });

  it('rejects a stale ref instead of clobbering it', async () => {
    store.readIndex.mockResolvedValue({
      index: {
        ...emptyIndex(),
        seq: 3,
        refs: new Map([['refs/heads/main', oid(0xff)]]),
      },
      etag: '"three"',
    });

    await expect(
      service.commitPush({
        actor: 'system',
        repoId: 'phantomknight287/ghost',
        transitions: [transition(0xaa, 0xbb)],
        body,
        packOffset: PACK_OFFSET,
      }),
    ).rejects.toBeInstanceOf(NonFastForwardError);
    expect(store.casIndex).not.toHaveBeenCalled();
    expect(store.deleteEntry).toHaveBeenCalledWith(
      'phantomknight287/ghost',
      store.putEntry.mock.calls[0][1],
    );
  });

  it('removes its entry when the repository is deleted under it', async () => {
    store.readIndex.mockRejectedValue(new RepositoryDeletedError());

    await expect(
      service.commitPush({
        actor: 'system',
        repoId: 'phantomknight287/ghost',
        transitions: [transition(0, 0xaa)],
        body,
        packOffset: PACK_OFFSET,
      }),
    ).rejects.toBeInstanceOf(RepositoryDeletedError);
    expect(store.deleteEntry).toHaveBeenCalledWith(
      'phantomknight287/ghost',
      store.putEntry.mock.calls[0][1],
    );
  });

  it('keeps its entry when the CAS fails without a verdict', async () => {
    store.readIndex.mockResolvedValue(null);
    store.casIndex.mockRejectedValue(new Error('socket hang up'));

    await expect(
      service.commitPush({
        actor: 'system',
        repoId: 'phantomknight287/ghost',
        transitions: [transition(0, 0xaa)],
        body,
        packOffset: PACK_OFFSET,
      }),
    ).rejects.toThrow('socket hang up');
    expect(store.deleteEntry).not.toHaveBeenCalled();
  });

  it('treats an already-recorded entry as committed', async () => {
    store.readIndex.mockImplementation(async () => ({
      index: {
        ...emptyIndex(),
        seq: 9,
        refs: new Map([['refs/heads/main', oid(0xbb)]]),
        layers: [
          {
            ulid: store.putEntry.mock.calls[0][1],
            packSha: Buffer.alloc(32),
            size: body.size - PACK_OFFSET,
          },
        ],
      },
      etag: '"nine"',
    }));

    const result = await service.commitPush({
      actor: 'system',
      repoId: 'phantomknight287/ghost',
      transitions: [transition(0xaa, 0xbb)],
      body,
      packOffset: PACK_OFFSET,
    });

    expect(result.seq).toBe(1);
    expect(store.casIndex).not.toHaveBeenCalled();
  });
});
