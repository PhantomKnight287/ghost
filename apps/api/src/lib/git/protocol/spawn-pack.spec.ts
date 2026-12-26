import { ChildProcess, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

  it('fails its output when the input closes before its end without saying why', async () => {
    const input = new PassThrough();
    const output = spawnPack({
      service: 'git-receive-pack',
      repoDirectory,
      input,
      warn: () => {},
    });
    input.write('00');
    setTimeout(() => input.destroy(), 50);

    await expect(text(output)).rejects.toMatchObject({
      code: 'ERR_STREAM_PREMATURE_CLOSE',
    });
  });

  it('fails its output when the input had already closed', async () => {
    const input = new PassThrough();
    input.destroy();

    await expect(
      text(
        spawnPack({
          service: 'git-receive-pack',
          repoDirectory,
          input,
          warn: () => {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'ERR_STREAM_PREMATURE_CLOSE' });
  });

  it('warns of a failure nobody is reading for yet, rather than taking the process down', async () => {
    const warn = vi.fn();
    const output = spawnPack({
      service: 'git-receive-pack',
      repoDirectory,
      input: new Readable({
        read() {
          this.destroy(new Error('the spool is gone'));
        },
      }),
      warn,
    });

    await vi.waitFor(() => expect(output.destroyed).toBe(true));
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('the spool is gone'),
      ),
    );
  });

  it('stops git once nobody wants its output', async () => {
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    const output = spawnPack({
      service: 'git-upload-pack',
      repoDirectory,
      // never ends, so git waits for the rest of the request
      input: new PassThrough(),
      warn: () => {},
    });

    output.destroy();

    await vi.waitFor(() => expect(kill).toHaveBeenCalledOnce());
    const child = kill.mock.contexts[0] as ChildProcess;
    await vi.waitFor(() => expect(child.signalCode).toBe('SIGTERM'));
    kill.mockRestore();
  });

  it('leaves a git that finished its answer to exit by itself', async () => {
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    const output = spawnPack({
      service: 'git-receive-pack',
      repoDirectory,
      flags: ['--advertise-refs'],
      warn: () => {},
    });

    await expect(text(output)).resolves.toContain('report-status');
    expect(output.destroyed).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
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
