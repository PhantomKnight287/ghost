import { Test, TestingModule } from '@nestjs/testing';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../../../database/database.module.js';
import { PushTransactionService } from '../wal/push-transaction.service.js';
import { RepositoryStorageService } from '../repository-storage/repository-storage.service.js';
import { WalStoreService } from '../wal/wal-store.service.js';
import {
  ZERO_OID,
  type RefTransition,
} from '../../../lib/git/wal/wal.types.js';
import { bufferBody } from '../../../lib/git/protocol/git-request-body.js';
import { RepositoryMaterializerService } from './repository-materializer.service.js';
import { InMemoryWalStore } from '../../../lib/git/materializer/wal-store.fake.js';

const REPO_ID = 'phantomknight287/ghost';

function git(cwd: string, ...args: string[]) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  return execFileSync('git', args, { cwd, encoding: 'utf8', env }).trim();
}

describe('RepositoryMaterializerService', () => {
  let root: string;
  let source: string;
  let cache: string;
  let store: InMemoryWalStore;
  let materializer: RepositoryMaterializerService;
  let pushes: PushTransactionService;

  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-wal-'));
    source = path.join(root, 'source');
    cache = path.join(root, 'cache.git');

    execFileSync('git', ['init', '-b', 'main', source]);
    git(source, 'config', 'user.email', 'test@example.com');
    git(source, 'config', 'user.name', 'Test');
    execFileSync('git', ['init', '--bare', '-b', 'main', cache]);

    store = new InMemoryWalStore();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RepositoryMaterializerService,
        PushTransactionService,
        { provide: WalStoreService, useValue: store },
        // These pushes are the system's, which request no check suites.
        { provide: DATABASE, useValue: {} },
        {
          provide: RepositoryStorageService,
          useValue: { getRepoPath: async () => cache },
        },
      ],
    }).compile();

    materializer = module.get(RepositoryMaterializerService);
    pushes = module.get(PushTransactionService);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Commits a file in the source repo and pushes it through the log. */
  async function commitAndLog(file: string, contents: string) {
    const before = headOid();
    writeFileSync(path.join(source, file), contents);
    git(source, 'add', file);
    git(source, 'commit', '-m', `add ${file}`);
    const after = headOid();

    const transition: RefTransition = {
      ref: 'refs/heads/main',
      oldOid: before ? Buffer.from(before, 'hex') : ZERO_OID,
      newOid: Buffer.from(after, 'hex'),
    };

    await pushes.commitPush({
      actor: 'system',
      repoId: REPO_ID,
      transitions: [transition],
      body: bufferBody(packSince(before)),
      packOffset: 0,
    });

    return after;
  }

  function headOid() {
    try {
      return git(source, 'rev-parse', '--verify', '--quiet', 'refs/heads/main');
    } catch {
      return '';
    }
  }

  /** The objects reachable from main but not from `exclude` - a thin pack. */
  function packSince(exclude: string) {
    const revs = exclude
      ? `refs/heads/main\n^${exclude}\n`
      : 'refs/heads/main\n';
    return execFileSync(
      'git',
      ['pack-objects', '--stdout', '--revs', '--thin'],
      {
        cwd: source,
        input: revs,
        maxBuffer: 1 << 28,
      },
    );
  }

  /** Everything a cache holds that a reader can see: its refs and every object they reach. */
  const contents = (directory: string) => ({
    refs: git(directory, 'for-each-ref'),
    objects: git(directory, 'rev-list', '--objects', '--all')
      .split('\n')
      .sort(),
  });

  /** An empty cache brought up to the log by replaying every layer, checkpoint or not. */
  async function fullReplay() {
    const { index, etag } = (await store.readIndex(REPO_ID))!;
    const plain = new InMemoryWalStore();
    vi.spyOn(plain, 'readIndex').mockResolvedValue({
      index: { ...index, checkpoint: null },
      etag,
    });
    vi.spyOn(plain, 'openEntryPack').mockImplementation((repoId, ulid) =>
      store.openEntryPack(repoId, ulid),
    );
    const fresh = path.join(root, 'full.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', fresh]);
    await new RepositoryMaterializerService(
      plain as unknown as WalStoreService,
      {} as RepositoryStorageService,
    ).materialize(REPO_ID, fresh, null);
    return contents(fresh);
  }

  /** Names a checkpoint of layers 1 to `seq` in the index; `damage` changes the pack that is stored under it. */
  async function checkpointThrough(
    seq: number,
    { upload = true, damage = (pack: Buffer) => pack } = {},
  ) {
    const { index, etag } = (await store.readIndex(REPO_ID))!;
    const scratch = path.join(root, 'scratch.git');
    execFileSync('git', ['init', '-q', '--bare', scratch]);
    for (const { ulid } of index.layers.slice(0, seq)) {
      const entry = await store.openEntryPack(REPO_ID, ulid);
      execFileSync('git', ['index-pack', '--fix-thin', '--stdin'], {
        cwd: scratch,
        input: await buffer(entry),
      });
    }
    git(scratch, 'repack', '-a', '-d', '-q', '--keep-unreachable');
    const packs = path.join(scratch, 'objects', 'pack');
    const file = (extension: string) =>
      readFileSync(
        path.join(
          packs,
          readdirSync(packs).find((name) => name.endsWith(extension))!,
        ),
      );
    const pack = file('.pack');
    const checkpoint = {
      seq,
      packSha: createHash('sha256').update(pack).digest(),
    };
    if (upload)
      await store.putCheckpoint(REPO_ID, checkpoint, {
        pack: bufferBody(damage(pack)),
        idx: bufferBody(file('.idx')),
      });
    await store.casIndex(REPO_ID, { ...index, checkpoint }, etag);
  }

  describe('with a checkpoint', () => {
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    it('opens an empty cache from it and the layers after it', async () => {
      for (const file of ['a', 'b', 'c', 'd']) await commitAndLog(file, file);
      await checkpointThrough(3);
      const { index } = (await store.readIndex(REPO_ID))!;
      const expected = await fullReplay();
      const opened = vi.spyOn(store, 'openEntryPack');

      await materializer.materialize(REPO_ID, cache, null);

      expect(opened.mock.calls.map(([, ulid]) => ulid)).toEqual([
        index.layers[3].ulid,
      ]);
      expect(contents(cache)).toEqual(expected);
      expect(warn).not.toHaveBeenCalled();
    });

    it('brings a cache part-way through it to the same place', async () => {
      for (const file of ['a', 'b']) await commitAndLog(file, file);
      await materializer.materialize(REPO_ID, cache, null);
      for (const file of ['c', 'd']) await commitAndLog(file, file);
      await checkpointThrough(3);

      await materializer.materialize(REPO_ID, cache, null);

      expect(contents(cache)).toEqual(await fullReplay());
    });

    it('leaves it alone when the cache is already past it', async () => {
      for (const file of ['a', 'b', 'c']) await commitAndLog(file, file);
      await materializer.materialize(REPO_ID, cache, null);
      await commitAndLog('d', 'd');
      await checkpointThrough(3);
      const opened = vi.spyOn(store, 'openCheckpoint');

      const { seq } = await materializer.materialize(REPO_ID, cache, null);

      expect(seq).toBe(4);
      expect(opened).not.toHaveBeenCalled();
    });

    it('replays a small layer rather than download a large checkpoint for it', async () => {
      await commitAndLog('large', randomBytes(6 << 20).toString('latin1'));
      await materializer.materialize(REPO_ID, cache, null);
      await commitAndLog('small', 'small');
      await checkpointThrough(2);
      const opened = vi.spyOn(store, 'openCheckpoint');

      await materializer.materialize(REPO_ID, cache, null);

      expect(opened).not.toHaveBeenCalled();
      expect(contents(cache)).toEqual(await fullReplay());
    });

    it.each([
      ['missing', { upload: false }, 'checkpoints/3-'],
      [
        'damaged',
        { damage: (pack: Buffer) => pack.subarray(0, -1) },
        'the pack is not the one named',
      ],
    ])(
      'replays every layer when it is %s, and says so',
      async (_, options, reason) => {
        for (const file of ['a', 'b', 'c', 'd']) await commitAndLog(file, file);
        await checkpointThrough(3, options);

        await materializer.materialize(REPO_ID, cache, null);

        expect(contents(cache)).toEqual(await fullReplay());
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(new RegExp(`${REPO_ID}.*${reason}`)),
        );
      },
    );
  });

  it('leaves a cache untouched when the log is empty', async () => {
    const index = await materializer.materialize(REPO_ID, cache, null);

    expect(index.seq).toBe(0);
    expect(git(cache, 'for-each-ref', '--format=%(refname)')).toBe('');
  });

  it('opens a repository at its cache directory, current with the log', async () => {
    const oid = await commitAndLog('README.md', '# ghost\n');

    expect(await materializer.open({ id: REPO_ID, defaultBranch: null })).toBe(
      cache,
    );
    expect(git(cache, 'rev-parse', 'refs/heads/main')).toBe(oid);
  });

  it('reconstructs a repository from the log alone', async () => {
    const oid = await commitAndLog('README.md', '# ghost\n');

    await materializer.materialize(REPO_ID, cache, null);

    expect(git(cache, 'rev-parse', 'refs/heads/main')).toBe(oid);
    expect(git(cache, 'cat-file', '-p', `${oid}:README.md`)).toBe('# ghost');
  });

  it('points HEAD at a branch that exists so clones are not empty', async () => {
    await commitAndLog('README.md', '# ghost\n');
    await materializer.materialize(REPO_ID, cache, null);

    expect(git(cache, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');

    const clone = path.join(root, 'clone');
    execFileSync('git', ['clone', cache, clone]);
    expect(git(clone, 'log', '-1', '--format=%s')).toBe('add README.md');
  });

  it('points HEAD at the chosen default branch, even on a current cache', async () => {
    const oid = await commitAndLog('README.md', '# ghost\n');
    await pushes.commitPush({
      actor: 'system',
      repoId: REPO_ID,
      transitions: [
        {
          ref: 'refs/heads/dev',
          oldOid: ZERO_OID,
          newOid: Buffer.from(oid, 'hex'),
        },
      ],
      body: bufferBody(packSince(oid)),
      packOffset: 0,
    });

    await materializer.materialize(REPO_ID, cache, null);
    expect(git(cache, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');

    await materializer.materialize(REPO_ID, cache, 'dev');
    expect(git(cache, 'symbolic-ref', 'HEAD')).toBe('refs/heads/dev');
  });

  it('points HEAD at the branch of a caller that joins a replay started for another', async () => {
    const oid = await commitAndLog('README.md', '# ghost');
    await pushes.commitPush({
      actor: 'system',
      repoId: REPO_ID,
      transitions: [
        {
          ref: 'refs/heads/dev',
          oldOid: ZERO_OID,
          newOid: Buffer.from(oid, 'hex'),
        },
      ],
      body: bufferBody(Buffer.alloc(0)),
      packOffset: 0,
    });

    await Promise.all([
      materializer.materialize(REPO_ID, cache, 'main'),
      materializer.materialize(REPO_ID, cache, 'dev'),
    ]);

    expect(git(cache, 'symbolic-ref', 'HEAD')).toBe('refs/heads/dev');
  });

  it('ignores a chosen default branch the log does not carry', async () => {
    await commitAndLog('README.md', '# ghost\n');
    await materializer.materialize(REPO_ID, cache, 'gone');

    expect(git(cache, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  });

  it('replays thin packs in sequence order across several pushes', async () => {
    await commitAndLog('a.txt', 'one\n');
    await commitAndLog('b.txt', 'two\n');
    const third = await commitAndLog('c.txt', 'three\n');

    await materializer.materialize(REPO_ID, cache, null);

    expect(git(cache, 'rev-parse', 'refs/heads/main')).toBe(third);
    expect(git(cache, 'rev-list', '--count', 'refs/heads/main')).toBe('3');
  });

  it('replays only what the cache is missing', async () => {
    await commitAndLog('a.txt', 'one\n');
    await materializer.materialize(REPO_ID, cache, null);

    const second = await commitAndLog('b.txt', 'two\n');
    const index = await materializer.materialize(REPO_ID, cache, null);

    expect(index.seq).toBe(2);
    expect(git(cache, 'rev-parse', 'refs/heads/main')).toBe(second);
  });

  it('is a no-op once the cache has caught up', async () => {
    await commitAndLog('a.txt', 'one\n');
    await materializer.materialize(REPO_ID, cache, null);
    const before = git(cache, 'rev-parse', 'refs/heads/main');

    const index = await materializer.materialize(REPO_ID, cache, null);

    expect(index.seq).toBe(1);
    expect(git(cache, 'rev-parse', 'refs/heads/main')).toBe(before);
  });

  it('deletes a cached ref the log no longer carries', async () => {
    const oid = await commitAndLog('a.txt', 'one\n');
    await materializer.materialize(REPO_ID, cache, null);

    git(cache, 'update-ref', 'refs/heads/stale', oid);
    await pushes.commitPush({
      actor: 'system',
      repoId: REPO_ID,
      transitions: [
        {
          ref: 'refs/heads/main',
          oldOid: Buffer.from(oid, 'hex'),
          newOid: Buffer.from(oid, 'hex'),
        },
      ],
      body: bufferBody(Buffer.alloc(0)),
      packOffset: 0,
    });

    await materializer.materialize(REPO_ID, cache, null);

    expect(git(cache, 'for-each-ref', '--format=%(refname)')).toBe(
      'refs/heads/main',
    );
  });

  it('collapses concurrent materializations of the same repository', async () => {
    await commitAndLog('a.txt', 'one\n');

    const [first, second] = await Promise.all([
      materializer.materialize(REPO_ID, cache, null),
      materializer.materialize(REPO_ID, cache, null),
    ]);

    expect(first).toBe(second);
  });
});
