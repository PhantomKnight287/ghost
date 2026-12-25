import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { spawnPack } from './spawn-pack.js';

describe('spawnPack', () => {
  let repoDirectory: string;

  beforeEach(() => {
    repoDirectory = mkdtempSync(path.join(tmpdir(), 'ghost-spawn-pack-'));
    execFileSync('git', ['init', '-q', '--bare', repoDirectory]);
  });
  afterEach(() => rmSync(repoDirectory, { recursive: true, force: true }));

  it('fails its output when the input breaks off, rather than leaving git waiting', async () => {
    const output = spawnPack({
      service: 'git-receive-pack',
      repoDirectory,
      input: Readable.from(
        (function* () {
          yield Buffer.from('00');
          throw new Error('the spool is gone');
        })(),
      ),
      warn: () => {},
    });

    await expect(text(output)).rejects.toThrow('the spool is gone');
  });

  it('keeps the output of a git that stops before reading everything', async () => {
    const output = spawnPack({
      service: 'git-receive-pack',
      repoDirectory,
      // a flush packet ends the request, and more than a pipe holds follows it
      input: Readable.from([Buffer.from('0000'), Buffer.alloc(8 << 20)]),
      warn: () => {},
    });

    await expect(text(output)).resolves.toBe('');
  });
});
