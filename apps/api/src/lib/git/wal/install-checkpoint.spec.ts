import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installCheckpoint } from './install-checkpoint.js';
import { CheckpointDamagedError } from './wal.errors.js';

describe('installCheckpoint', () => {
  let root: string;
  let source: string;
  let target: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-install-'));
    source = path.join(root, 'source');
    target = path.join(root, 'target.git');
    execFileSync('git', ['init', '-q', '-b', 'main', source]);
    git(source, 'config', 'user.email', 'test@example.com');
    git(source, 'config', 'user.name', 'Test');
    execFileSync('git', ['init', '-q', '--bare', target]);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  /** Commits, repacks everything, and returns the one pack that leaves. */
  function commitAndPack(contents: string) {
    writeFileSync(path.join(source, 'a.txt'), contents);
    git(source, 'add', '-A');
    git(source, 'commit', '-q', '-m', contents);
    git(source, 'repack', '-a', '-d', '-q');
    const directory = path.join(source, '.git', 'objects', 'pack');
    const name = readdirSync(directory).find((file) => file.endsWith('.pack'))!;
    return {
      name,
      pack: readFileSync(path.join(directory, name)),
      idx: readFileSync(path.join(directory, name.replace(/\.pack$/, '.idx'))),
    };
  }

  const install = (files: { pack: Buffer; idx: Buffer }, packSha: Buffer) =>
    installCheckpoint({
      gitDir: target,
      packSha,
      open: async (extension) => Readable.from([files[extension]]),
    });
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
  const installed = () => readdirSync(path.join(target, 'objects', 'pack'));

  it('installs a pack git can read without indexing it', async () => {
    const files = commitAndPack('one');

    await install(files, sha256(files.pack));

    expect(
      git(target, 'cat-file', '-t', git(source, 'rev-parse', 'HEAD')),
    ).toBe('commit');
    expect(installed().sort()).toEqual(
      [files.name, files.name.replace(/\.pack$/, '.idx')].sort(),
    );
    expect(readdirSync(path.join(target, 'objects')).sort()).toEqual([
      'info',
      'pack',
    ]);
  });

  it('stops the other download when one fails, and says why', async () => {
    const { pack } = commitAndPack('one');
    const endless = new Readable({ read() {} });
    endless.push(pack.subarray(0, 10));

    await expect(
      installCheckpoint({
        gitDir: target,
        packSha: sha256(pack),
        open: async (extension) => {
          if (extension === 'pack') return endless;
          throw new Error('there is no idx');
        },
      }),
    ).rejects.toThrow('there is no idx');

    expect(endless.destroyed).toBe(true);
    expect(readdirSync(path.join(target, 'objects')).sort()).toEqual([
      'info',
      'pack',
    ]);
  });

  it('gives up on a download that has not started when the other fails', async () => {
    const { pack } = commitAndPack('one');
    let givenUp: unknown;

    await expect(
      installCheckpoint({
        gitDir: target,
        packSha: sha256(pack),
        open: async (extension, signal) => {
          if (extension === 'idx') throw new Error('there is no idx');
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              givenUp = signal.reason;
              reject(signal.reason);
            }),
          );
        },
      }),
    ).rejects.toThrow('there is no idx');
    expect(givenUp).toEqual(new Error('there is no idx'));
  });

  it('takes the pack back out when its idx cannot follow', async () => {
    const files = commitAndPack('one');
    const idx = files.name.replace(/\.pack$/, '.idx');
    // a directory in its place is what makes the rename fail
    mkdirSync(path.join(target, 'objects', 'pack', idx));

    await expect(install(files, sha256(files.pack))).rejects.toThrow();

    expect(installed()).toEqual([idx]);
  });

  it('leaves a pack that was already there when the idx cannot follow', async () => {
    const files = commitAndPack('one');
    const idx = files.name.replace(/\.pack$/, '.idx');
    const packs = path.join(target, 'objects', 'pack');
    writeFileSync(path.join(packs, files.name), files.pack);
    mkdirSync(path.join(packs, idx));

    await expect(install(files, sha256(files.pack))).rejects.toThrow();

    expect(installed().sort()).toEqual([files.name, idx].sort());
  });

  it.each([
    [
      'a pack that is not the one the index names',
      ({ pack, idx }: { pack: Buffer; idx: Buffer }) => {
        const damaged = Buffer.from(pack);
        damaged[20] ^= 0xff;
        return { pack: damaged, idx };
      },
    ],
    [
      'an idx cut short',
      ({ pack, idx }: { pack: Buffer; idx: Buffer }) => ({
        pack,
        idx: idx.subarray(0, -100),
      }),
    ],
    [
      'an idx with nothing in it',
      ({ pack }: { pack: Buffer }) => ({ pack, idx: Buffer.alloc(0) }),
    ],
    [
      'the idx of another pack',
      ({ pack }: { pack: Buffer }) => ({
        pack,
        idx: commitAndPack('two').idx,
      }),
    ],
  ])('refuses %s and leaves nothing behind', async (_, damage) => {
    const files = commitAndPack('one');

    await expect(
      install(damage(files), sha256(files.pack)),
    ).rejects.toBeInstanceOf(CheckpointDamagedError);

    expect(installed()).toEqual([]);
    expect(readdirSync(path.join(target, 'objects')).sort()).toEqual([
      'info',
      'pack',
    ]);
  });
});
