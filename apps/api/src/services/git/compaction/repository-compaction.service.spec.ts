import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { InMemoryWalStore } from '../../../lib/git/materializer/wal-store.fake.js';
import { createUlid } from '../../../lib/git/wal/ulid.js';
import { encodeIndex } from '../../../lib/git/wal/wal-codec.js';
import {
  CheckpointTooLargeError,
  RepositoryDeletedError,
} from '../../../lib/git/wal/wal.errors.js';
import { ZERO_OID } from '../../../lib/git/wal/wal.types.js';
import { RepositoryMaterializerService } from '../materializer/repository-materializer.service.js';
import type { RepositoryStorageService } from '../repository-storage/repository-storage.service.js';
import type { WalStoreService } from '../wal/wal-store.service.js';
import { RepositoryCompactionService } from './repository-compaction.service.js';

const REPO = 'repo_compact';
const HOUR_MS = 60 * 60 * 1000;
const identity = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};

describe('RepositoryCompactionService', () => {
  let root: string;
  let work: string;
  let store: InMemoryWalStore;
  let compaction: RepositoryCompactionService;
  /** Where each branch of the log stands. */
  let tips: Map<string, string>;

  const git = (cwd: string, args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd,
      env: { ...process.env, ...identity },
      input,
      maxBuffer: 1 << 26,
    });
  const text = (cwd: string, ...args: string[]) =>
    git(cwd, args).toString('utf8').trim();

  /** Pushes one commit to `branch`, as thin as git makes it, by a push `ageMs` old. */
  async function push(
    name: string,
    { branch = 'main', ageMs = 2 * HOUR_MS } = {},
  ) {
    const ref = `refs/heads/${branch}`;
    const before = tips.get(ref);
    git(work, [
      'checkout',
      '-q',
      before ?? '--orphan',
      ...(before ? [] : [name]),
    ]);
    writeFileSync(path.join(work, name), name);
    git(work, ['add', '-A']);
    git(work, ['commit', '-q', '-m', name]);
    const after = text(work, 'rev-parse', 'HEAD');
    const known = [...tips.values()].map((oid) => `^${oid}\n`).join('');
    await store.append(
      REPO,
      [
        {
          ref,
          oldOid: before ? Buffer.from(before, 'hex') : ZERO_OID,
          newOid: Buffer.from(after, 'hex'),
        },
      ],
      git(
        work,
        ['pack-objects', '--stdout', '--revs', '--thin', '-q'],
        `${after}\n${known}`,
      ),
      createUlid(Date.now() - ageMs),
    );
    tips.set(ref, after);
    return after;
  }

  async function pushMany(count: number) {
    for (let i = 1; i <= count; i++) await push(`file-${i}`);
  }

  async function deleteBranch(branch: string) {
    const ref = `refs/heads/${branch}`;
    await store.append(
      REPO,
      [
        {
          ref,
          oldOid: Buffer.from(tips.get(ref)!, 'hex'),
          newOid: ZERO_OID,
        },
      ],
      Buffer.alloc(0),
      createUlid(Date.now() - 2 * HOUR_MS),
    );
  }

  /** A cache brought up to the log from nothing. */
  async function openFresh() {
    const directory = mkdtempSync(path.join(root, 'fresh-'));
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', directory]);
    await new RepositoryMaterializerService(
      store as unknown as WalStoreService,
      {} as RepositoryStorageService,
    ).materialize(REPO, directory, null);
    return directory;
  }
  const held = (directory: string) => ({
    refs: text(directory, 'for-each-ref'),
    objects: text(
      directory,
      'cat-file',
      '--batch-all-objects',
      '--batch-check=%(objectname)',
    ),
  });
  const indexNow = async () => (await store.readIndex(REPO))!.index;
  const compact = (options = {}) =>
    compaction.compact(REPO, { minLayers: 1, dryRun: false, ...options });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-compact-spec-'));
    work = path.join(root, 'work');
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    store = new InMemoryWalStore();
    tips = new Map();
    compaction = new RepositoryCompactionService(
      store as unknown as WalStoreService,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it('builds a checkpoint an empty cache opens from', async () => {
    await pushMany(3);
    const expected = held(await openFresh());

    const report = await compact();

    const { checkpoint, layers } = await indexNow();
    expect(checkpoint!.seq).toBe(3);
    expect(report).toEqual({
      seq: 3,
      layers: 3,
      layerBytes: layers.reduce((total, { size }) => total + size, 0),
      checkpointBytes: expect.any(Number),
    });
    const replayed = vi.spyOn(store, 'openEntryPack');
    expect(held(await openFresh())).toEqual(expected);
    expect(replayed).not.toHaveBeenCalled();
  });

  it('keeps objects no ref reaches, since a later layer may build on them', async () => {
    await push('kept');
    const abandoned = await push('abandoned', { branch: 'gone' });
    await deleteBranch('gone');

    await compact();

    const fresh = await openFresh();
    expect(text(fresh, 'cat-file', '-t', abandoned)).toBe('commit');
  });

  it('stops before the first layer younger than an hour, even with older ones after it', async () => {
    await pushMany(2);
    await push('young', { ageMs: HOUR_MS / 2 });
    await push('old-again');

    expect((await compact())!.seq).toBe(2);
  });

  it('does nothing until enough layers have gathered since the last checkpoint', async () => {
    await pushMany(4);

    expect(await compact({ minLayers: 5 })).toBeNull();
    expect((await compact({ minLayers: 4 }))!.seq).toBe(4);
    await push('one-more');
    expect(await compact({ minLayers: 2 })).toBeNull();
    expect((await compact({ minLayers: 1 }))!.seq).toBe(5);
  });

  it('has nothing to do for a repository with no log, or no objects in it', async () => {
    expect(await compact()).toBeNull();
    await store.append(REPO, [], Buffer.alloc(0), createUlid(0));
    expect(await compact()).toBeNull();
  });

  it('changes nothing in the index but the checkpoint', async () => {
    await pushMany(3);
    const before = await indexNow();

    await compact();

    const after = await indexNow();
    expect(after.checkpoint).not.toBeNull();
    expect({ ...after, checkpoint: null }).toEqual(before);
  });

  it('keeps both the checkpoint and a push that lands first', async () => {
    await pushMany(3);
    const swap = store.casIndex.bind(store);
    vi.spyOn(store, 'casIndex').mockImplementationOnce(async (...args) => {
      vi.mocked(store.casIndex).mockImplementation(swap);
      await push('racing', { ageMs: 0 });
      return swap(...args);
    });

    await compact();

    const index = await indexNow();
    expect(index.seq).toBe(4);
    expect(index.checkpoint!.seq).toBe(3);
    expect(index.refs.get('refs/heads/main')!.toString('hex')).toBe(
      tips.get('refs/heads/main'),
    );
  });

  describe('when the log changes under it', () => {
    /** Runs `change` once the checkpoint is uploaded, before the index is read again. */
    function afterUpload(change: () => Promise<void> | void) {
      const upload = store.putCheckpoint.bind(store);
      const uploaded = vi
        .spyOn(store, 'putCheckpoint')
        .mockImplementationOnce(async (...args) => {
          await upload(...args);
          await change();
        });
      const isStored = async () => {
        const [repoId, checkpoint] = uploaded.mock.calls[0];
        return store.openCheckpoint(repoId, checkpoint, 'pack').then(
          () => true,
          () => false,
        );
      };
      return { isStored };
    }

    it('discards the checkpoint when a repair replaced a layer it covers', async () => {
      await pushMany(3);
      const { isStored } = afterUpload(async () => {
        const { index, etag } = (await store.readIndex(REPO))!;
        const [first, ...rest] = index.layers;
        await store.casIndex(
          REPO,
          { ...index, layers: [{ ...first, size: 0 }, ...rest] },
          etag,
        );
      });

      expect(await compact()).toBeNull();
      expect((await indexNow()).checkpoint).toBeNull();
      expect(await isStored()).toBe(false);
    });

    it('leaves nothing behind when the repository was deleted', async () => {
      await pushMany(3);
      const { isStored } = afterUpload(() => {
        vi.spyOn(store, 'readIndex').mockRejectedValue(
          new RepositoryDeletedError(),
        );
      });

      expect(await compact()).toBeNull();
      expect(await isStored()).toBe(false);
    });

    it('leaves nothing behind when the upload fails halfway through', async () => {
      await pushMany(3);
      const { isStored } = afterUpload(() => {
        throw new Error('object storage is unavailable');
      });

      await expect(compact()).rejects.toThrow('object storage is unavailable');
      expect((await indexNow()).checkpoint).toBeNull();
      expect(await isStored()).toBe(false);
    });

    it('leaves nothing behind when pushes keep winning the index', async () => {
      await pushMany(3);
      const { isStored } = afterUpload(() => {
        vi.spyOn(store, 'casIndex').mockResolvedValue(false);
      });

      await expect(compact()).rejects.toThrow('Too many concurrent pushes');
      expect(await isStored()).toBe(false);
    }, 15_000);

    it('discards the checkpoint when another run got further', async () => {
      await pushMany(3);
      const further = { seq: 3, packSha: Buffer.alloc(32, 0x22) };
      const { isStored } = afterUpload(async () => {
        const { index, etag } = (await store.readIndex(REPO))!;
        await store.casIndex(REPO, { ...index, checkpoint: further }, etag);
      });

      expect(await compact()).toBeNull();
      expect((await indexNow()).checkpoint).toEqual(further);
      expect(await isStored()).toBe(false);
    });

    it('keeps the objects when another run named the very same checkpoint', async () => {
      await pushMany(3);
      const upload = vi.spyOn(store, 'putCheckpoint');
      const { isStored } = afterUpload(async () => {
        const { index, etag } = (await store.readIndex(REPO))!;
        const [, checkpoint] = upload.mock.calls[0];
        await store.casIndex(REPO, { ...index, checkpoint }, etag);
      });

      expect(await compact()).toBeNull();
      expect(await isStored()).toBe(true);
    });
  });

  it('leaves a log that does not replay alone', async () => {
    await pushMany(2);
    await store.append(
      REPO,
      [],
      Buffer.from('PACK, but not one git can read'),
      createUlid(Date.now() - 2 * HOUR_MS),
    );
    const before = (await store.readIndex(REPO))!.etag;
    const upload = vi.spyOn(store, 'putCheckpoint');

    await expect(compact()).rejects.toThrow();

    expect(upload).not.toHaveBeenCalled();
    expect((await store.readIndex(REPO))!.etag).toBe(before);
  });

  it('leaves a log whose refs cannot be walked alone', async () => {
    await pushMany(1);
    const missing = 'ab'.repeat(20);
    await store.append(
      REPO,
      [
        {
          ref: 'refs/heads/evil',
          oldOid: ZERO_OID,
          newOid: Buffer.from(missing, 'hex'),
        },
      ],
      Buffer.alloc(0),
      createUlid(Date.now() - 2 * HOUR_MS),
    );

    await expect(compact()).rejects.toThrow();

    expect((await indexNow()).checkpoint).toBeNull();
  });

  it('leaves a log with a hole in its history alone', async () => {
    const lost = await push('lost');
    await push('after');
    const { index, etag } = (await store.readIndex(REPO))!;
    const [first, ...rest] = index.layers;
    await store.casIndex(
      REPO,
      { ...index, layers: [{ ...first, size: 0 }, ...rest] },
      etag,
    );

    await expect(compact()).rejects.toThrow(lost);

    expect((await indexNow()).checkpoint).toBeNull();
  });

  it('writes nothing on a dry run, and still reports', async () => {
    await pushMany(3);
    const before = (await store.readIndex(REPO))!.etag;
    const upload = vi.spyOn(store, 'putCheckpoint');

    const report = await compact({ dryRun: true });

    expect(report!.seq).toBe(3);
    expect(report!.checkpointBytes).toBeGreaterThan(0);
    expect(upload).not.toHaveBeenCalled();
    expect((await store.readIndex(REPO))!.etag).toBe(before);
  });

  it('rebuilds a checkpoint whose objects went missing', async () => {
    await pushMany(3);
    await compact();
    const { checkpoint } = await indexNow();
    await store.deleteCheckpointObjects([
      store.checkpointKey(REPO, checkpoint!, 'idx'),
    ]);

    expect((await compact({ minLayers: 3 }))!.seq).toBe(3);

    const replayed = vi.spyOn(store, 'openEntryPack');
    await openFresh();
    expect(replayed).not.toHaveBeenCalled();
    expect(await compact({ minLayers: 3 })).toBeNull();
  });

  it('refuses layers too large to store as one object, before fetching any', async () => {
    await pushMany(2);
    const { index, etag } = (await store.readIndex(REPO))!;
    const [first, second] = index.layers;
    await store.casIndex(
      REPO,
      { ...index, layers: [{ ...first, size: 5 * 1024 ** 3 }, second] },
      etag,
    );
    const fetched = vi.spyOn(store, 'openEntryPack');

    await expect(compact({ dryRun: true })).rejects.toBeInstanceOf(
      CheckpointTooLargeError,
    );
    expect(fetched).not.toHaveBeenCalled();
  });

  describe('sweeping', () => {
    const DAY_MS = 24 * HOUR_MS;
    const keys = async () =>
      (await store.listCheckpointObjects(REPO)).map(({ key }) => key);
    const age = () => {
      for (const key of store.storedAt.keys())
        store.storedAt.set(key, new Date(Date.now() - DAY_MS - 1));
    };

    it('removes a superseded checkpoint a day after it was made, and never the current one', async () => {
      await pushMany(2);
      await compact();
      const [old] = await keys();
      await push('more');
      await compact();
      expect(await keys()).toHaveLength(4);

      expect(await compaction.sweep(REPO)).toBe(0);
      age();
      expect(await compaction.sweep(REPO)).toBe(2);

      expect(await keys()).toHaveLength(2);
      expect(await keys()).not.toContain(old);
      const replayed = vi.spyOn(store, 'openEntryPack');
      await openFresh();
      expect(replayed).not.toHaveBeenCalled();
    });

    it('removes what a crash left of a repository deleted since', async () => {
      await pushMany(2);
      await compact();
      age();
      vi.spyOn(store, 'readIndex').mockRejectedValue(
        new RepositoryDeletedError(),
      );

      expect(await compaction.sweep(REPO)).toBe(2);
      expect(await keys()).toEqual([]);
    });
  });

  it('a revert removes the checkpoint it took out, not one it read before', async () => {
    await pushMany(2);
    await compact();
    await push('more');
    const read = store.readIndex.bind(store);
    vi.spyOn(store, 'readIndex').mockImplementationOnce(async (repoId) => {
      const before = await read(repoId);
      vi.mocked(store.readIndex).mockImplementation(read);
      await compact();
      return before;
    });

    expect(await compaction.revert(REPO)).toBe(true);

    const left = await store.listCheckpointObjects(REPO);
    expect(left.map(({ key }) => key)).toEqual([
      expect.stringContaining('/checkpoints/2-'),
      expect.stringContaining('/checkpoints/2-'),
    ]);
  });

  it('reverts to the exact index there was before', async () => {
    await pushMany(3);
    const before = encodeIndex(await indexNow());
    await compact();

    expect(await compaction.revert(REPO)).toBe(true);

    expect(encodeIndex(await indexNow())).toEqual(before);
    expect(await compaction.revert(REPO)).toBe(false);
  });
});
