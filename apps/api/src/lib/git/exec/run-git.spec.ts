import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';

import { runGit, runGitReadable, runGitStream } from './run-git.js';

// More than a pipe buffer holds, handed to a git command that exits without reading stdin, so the write fails with EPIPE.
const unread = {
  args: ['version'],
  gitDir: tmpdir(),
  input: Buffer.alloc(8 << 20),
};

describe('git exiting before it reads its input', () => {
  it('leaves runGit with the exit status, not an unhandled EPIPE', async () => {
    expect(await runGit(unread)).toContain('git version');
  });

  it('leaves runGit with the exit status when the input is a stream', async () => {
    const input = Readable.from([unread.input]);

    expect(await runGit({ ...unread, input })).toContain('git version');
  });

  it('leaves runGitStream with the exit status, not an unhandled EPIPE', async () => {
    let output = '';
    for await (const chunk of runGitStream(unread)) output += chunk;
    expect(output).toContain('git version');
  });
});

describe('runGitStream', () => {
  it('ends when git closes while the consumer is still busy with the last chunk', async () => {
    let output = '';
    for await (const chunk of runGitStream({
      args: ['--version'],
      gitDir: tmpdir(),
    })) {
      output += chunk;
      await delay(200);
    }

    expect(output).toMatch(/^git version/);
  });

  it('reports a failure from a git that closed while the consumer was busy', async () => {
    const read = async () => {
      for await (const _ of runGitStream({
        args: ['-c', 'alias.fail=!echo partial; exit 3', 'fail'],
        gitDir: tmpdir(),
      })) {
        await delay(200);
      }
    };

    await expect(read()).rejects.toMatchObject({ exitCode: 3 });
  });
});

describe('input that breaks off before its end', () => {
  // git reads its input to the end before answering, so it would wait for the rest forever.
  const cutOff = () => ({
    args: ['hash-object', '--stdin'],
    gitDir: tmpdir(),
    input: Readable.from(
      (function* () {
        yield Buffer.from('the first half');
        throw new Error('the connection dropped');
      })(),
    ),
  });

  it('fails runGit with what broke it', async () => {
    await expect(runGit(cutOff())).rejects.toThrow('the connection dropped');
  });

  it('fails runGitStream with what broke it', async () => {
    await expect(async () => {
      for await (const _ of runGitStream(cutOff()));
    }).rejects.toThrow('the connection dropped');
  });

  it('fails when the source closes without a word', async () => {
    const input = new Readable({ read() {} });
    input.push('the first half');
    setTimeout(() => input.destroy(), 20);

    await expect(runGit({ ...cutOff(), input })).rejects.toThrow(
      'Premature close',
    );
  });
});

describe('runGitReadable', () => {
  it('errors the stream when git fails, rather than ending it as if complete', async () => {
    const stream = runGitReadable({
      args: ['cat-file', 'blob', 'HEAD'],
      gitDir: tmpdir(),
    });
    await expect(text(stream)).rejects.toThrow();
  });

  it('errors the stream when git cannot be started', async () => {
    const stream = runGitReadable({
      args: ['version'],
      gitDir: tmpdir(),
      env: { PATH: '' },
    });
    await expect(text(stream)).rejects.toThrow(/ENOENT/);
  });

  it('kills git when the consumer stops reading', async () => {
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    // a daemon writes nothing and never exits on its own
    const stream = runGitReadable({
      args: [
        'daemon',
        '--listen=127.0.0.1',
        '--port=0',
        `--base-path=${tmpdir()}`,
      ],
      gitDir: tmpdir(),
    });
    stream.destroy();
    await once(stream, 'close');
    expect(kill).toHaveBeenCalledWith('SIGTERM');
    kill.mockRestore();
  });
});
