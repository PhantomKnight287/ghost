import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { bufferBody } from '../src/lib/git/protocol/git-request-body.js';
import { createUlid } from '../src/lib/git/wal/ulid.js';
import { encodeEntryHeader } from '../src/lib/git/wal/wal-codec.js';
import { RepositoryCompactionService } from '../src/services/git/compaction/repository-compaction.service.js';
import { RepositoryStorageService } from '../src/services/git/repository-storage/repository-storage.service.js';
import { WalStoreService } from '../src/services/git/wal/wal-store.service.js';
import { S3Service } from '../src/services/s3/s3.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

const PUSHES = 5;
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

/** Against real object storage: a compacted repository opens from its checkpoint, and pushing, forking and deleting it work as before. */
describe.skipIf(!hasBackends)('checkpoints', () => {
  let app: INestApplication;
  let origin: string;
  let owner: { cookie: string; key: string };
  let forker: { cookie: string; key: string };
  let work: string;
  let repositoryId: string;
  let store: WalStoreService;
  let compaction: RepositoryCompactionService;
  const username = `ckptowner${Date.now()}`;
  const forkerName = `ckptforker${Date.now()}`;

  const remote = (name = username, key = owner.key) =>
    `${origin.replace('://', `://${name}:${key}@`)}/${name}/packed.git`;
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
      { cwd: work, encoding: 'utf8' },
    ).trim();
  // The server runs in this process, so anything that talks to it must not block the event loop.
  const run = (...args: string[]) =>
    promisify(execFile)('git', args, {
      cwd: work,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  const push = async (name: string) => {
    writeFileSync(path.join(work, name), `${name}\n`);
    git('add', '.');
    git('commit', '-q', '-m', name);
    await run('push', '-q', remote(), 'main');
  };

  /** Clones with nothing cached, and says where HEAD is and which layers the server had to replay. */
  async function cloneCold(id: string, url: string) {
    await app.get(RepositoryStorageService, { strict: false }).remove(id);
    const replayed = vi.spyOn(WalStoreService.prototype, 'openEntryPack');
    const target = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-cold-'));
    try {
      await run('clone', '-q', url, target);
      execFileSync('git', ['-C', target, 'fsck', '--strict']);
      return {
        head: execFileSync('git', ['-C', target, 'rev-parse', 'HEAD'], {
          encoding: 'utf8',
        }).trim(),
        replayed: replayed.mock.calls.length,
      };
    } finally {
      replayed.mockRestore();
      rmSync(target, { recursive: true, force: true });
    }
  }

  /** Rewrites the log as if every push in it had been made two hours ago, since compaction leaves the last hour alone. */
  async function age(id: string) {
    const { index, etag } = (await store.readIndex(id))!;
    const layers = await Promise.all(
      index.layers.map(async (layer) => {
        const header = (await store.readEntryHeader(id, layer.ulid))!;
        const ulid = createUlid(Date.now() - TWO_HOURS_MS);
        const pack = await buffer(await store.openEntryPack(id, layer.ulid));
        await store.putEntry(
          id,
          ulid,
          encodeEntryHeader({ ...header, ulid }),
          bufferBody(pack),
        );
        return { ...layer, ulid };
      }),
    );
    expect(await store.casIndex(id, { ...index, layers }, etag)).toBe(true);
  }

  const storedKeys = async (id: string) => {
    const s3 = app.get(S3Service, { strict: false });
    const listed = await s3.listObjectsV2({
      Bucket: s3.bucket,
      Prefix: `repos/${id}/`,
    });
    return (listed.Contents ?? []).map(({ Key }) => Key!);
  };

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    owner = await signUp(app, username);
    forker = await signUp(app, forkerName);
    store = app.get(WalStoreService, { strict: false });
    compaction = new RepositoryCompactionService(store);
    const { body } = await request(app.getHttpServer())
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: 'packed', visibility: 'public' })
      .expect(201);
    repositoryId = body.id;

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-ckpt-'));
    git('init', '-q', '-b', 'main');
    for (let i = 1; i <= PUSHES; i++) await push(`file-${i}`);
    await age(repositoryId);
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('opens a compacted repository without replaying a layer', async () => {
    expect(await cloneCold(repositoryId, remote())).toEqual({
      head: git('rev-parse', 'HEAD'),
      replayed: PUSHES,
    });

    const report = await compaction.compact(repositoryId, {
      minLayers: PUSHES,
      dryRun: false,
    });

    expect(report?.seq).toBe(PUSHES);
    expect(await cloneCold(repositoryId, remote())).toEqual({
      head: git('rev-parse', 'HEAD'),
      replayed: 0,
    });
  });

  it('takes a push on top, and replays only that', async () => {
    await push('after');

    expect(await cloneCold(repositoryId, remote())).toEqual({
      head: git('rev-parse', 'HEAD'),
      replayed: 1,
    });
  });

  it('gives a fork the checkpoint too', async () => {
    await request(app.getHttpServer())
      .post(`/api/repositories/${username}/packed/fork`)
      .set('cookie', forker.cookie)
      .send({ name: 'packed', visibility: 'public' })
      .expect(201);
    const { body: fork } = await request(app.getHttpServer())
      .get(`/api/repositories/${forkerName}/packed`)
      .set('cookie', forker.cookie)
      .expect(200);

    expect(await cloneCold(fork.id, remote(forkerName, forker.key))).toEqual({
      head: git('rev-parse', 'HEAD'),
      replayed: 1,
    });
  });

  it('opens from the layers once reverted', async () => {
    expect(await compaction.revert(repositoryId)).toBe(true);

    expect(
      (await storedKeys(repositoryId)).filter((key) =>
        key.includes('/checkpoints/'),
      ),
    ).toEqual([]);
    expect(await cloneCold(repositoryId, remote())).toEqual({
      head: git('rev-parse', 'HEAD'),
      replayed: PUSHES + 1,
    });
  });

  it('compacts and reverts from the command line', async () => {
    const script = (...args: string[]) =>
      promisify(execFile)(
        'bun',
        ['src/scripts/compact-repositories.ts', ...args],
        {
          cwd: path.resolve(import.meta.dirname, '..'),
          env: { ...process.env, COMPACT_MIN_LAYERS: String(PUSHES) },
        },
      ).then(({ stdout }) => stdout);
    const name = `${username}/packed`;
    const checkpoint = async () =>
      (await store.readIndex(repositoryId))!.index.checkpoint;

    expect(await script('--dry-run', name)).toContain(
      `would be compacted through ${PUSHES}`,
    );
    expect(await checkpoint()).toBeNull();

    expect(await script(name)).toContain(`compacted through ${PUSHES}`);
    expect((await checkpoint())?.seq).toBe(PUSHES);
    expect(await script(name)).toContain(
      '1 repositories checked, 0 compacted, 0 unused checkpoint files deleted, 0 failed',
    );

    expect(await script('--revert', name)).toContain('1 reverted');
    expect(await checkpoint()).toBeNull();

    await expect(script('--revert', '--dry-run')).rejects.toMatchObject({
      code: 2,
    });
    await expect(script('nobody/nothing')).rejects.toMatchObject({ code: 1 });
  }, 60_000);

  it('sweeps what a crashed compaction left, even of a repository with no row', async () => {
    const orphan = `repo_orphan${Date.now()}`;
    const checkpoint = { seq: 1, packSha: Buffer.alloc(32, 0x22) };
    await store.putCheckpoint(orphan, checkpoint, {
      pack: bufferBody(Buffer.from('PACK')),
      idx: bufferBody(Buffer.from('INDEX')),
    });
    const ids: string[] = [];
    for await (const id of store.repositoryIds()) ids.push(id);
    expect(ids).toEqual(expect.arrayContaining([orphan, repositoryId]));
    expect(await store.hasCheckpoint(orphan, checkpoint)).toBe(true);
    expect(await compaction.sweep(orphan)).toBe(0);

    const list = store.listCheckpointObjects.bind(store);
    const aged = vi
      .spyOn(store, 'listCheckpointObjects')
      .mockImplementation(async (id) =>
        (await list(id)).map(({ key }) => ({ key, storedAt: new Date(0) })),
      );
    expect(await compaction.sweep(orphan)).toBe(2);
    aged.mockRestore();

    expect(await store.hasCheckpoint(orphan, checkpoint)).toBe(false);
    expect(await storedKeys(orphan)).toEqual([]);
  });

  it('leaves only the tombstone when a compacted repository is deleted', async () => {
    await compaction.compact(repositoryId, { minLayers: 1, dryRun: false });
    expect(await storedKeys(repositoryId)).toHaveLength(
      // the index, the checkpoint's two files, each push, and each push before it was aged
      1 + 2 + (PUSHES + 1) + PUSHES,
    );

    await request(app.getHttpServer())
      .delete(`/api/repositories/${username}/packed`)
      .set('cookie', owner.cookie)
      .expect(204);

    expect(await storedKeys(repositoryId)).toEqual([
      `repos/${repositoryId}/index`,
    ]);
  });
});
