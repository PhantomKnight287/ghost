import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { outdatedThreads } from './outdated-threads.js';

describe('outdatedThreads', () => {
  let root: string;
  let gitDir: string;
  let baseSha: string;
  let first: string;
  let headSha: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-outdated-'));
    gitDir = path.join(root, '.git');
    const env = { ...process.env };
    delete env.GIT_DIR;
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', env }).trim();
    const commit = (files: Record<string, string>, message: string) => {
      for (const [name, content] of Object.entries(files))
        writeFileSync(path.join(root, name), content);
      git('add', '-A');
      git('commit', '-q', '-m', message);
      return git('rev-parse', 'HEAD');
    };

    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    baseSha = commit({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, 'base');
    first = commit({ 'a.txt': 'a\nmore\n', 'b.txt': 'b\nmore\n' }, 'first');
    headSha = commit({ 'a.txt': 'a\nmore\nagain\n' }, 'second');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const check = (
    threads: {
      id: string;
      path: string;
      commitSha: string;
      baseSha?: string;
    }[],
  ) =>
    outdatedThreads({
      gitDir,
      baseSha,
      mergeBase: baseSha,
      headSha,
      threads: threads.map((thread) => ({ baseSha: null, ...thread })),
    });

  it('outdates a thread whose file changed since its commit', async () => {
    expect(await check([{ id: 'a', path: 'a.txt', commitSha: first }])).toEqual(
      new Set(['a']),
    );
  });

  it('keeps a thread whose file the later commits left alone', async () => {
    expect(await check([{ id: 'b', path: 'b.txt', commitSha: first }])).toEqual(
      new Set(),
    );
  });

  it('keeps a thread on the head', async () => {
    expect(
      await check([{ id: 'a', path: 'a.txt', commitSha: headSha }]),
    ).toEqual(new Set());
  });

  it('measures a thread from the base its diff was taken from', async () => {
    expect(
      await check([{ id: 'b', path: 'b.txt', commitSha: first, baseSha }]),
    ).toEqual(new Set());
    // From `first` itself the file showed no change, so the diff that holds it now is not the one commented on.
    expect(
      await check([
        { id: 'b', path: 'b.txt', commitSha: first, baseSha: first },
      ]),
    ).toEqual(new Set(['b']));
  });

  it('outdates a thread on a commit that cannot be read', async () => {
    expect(
      await check([{ id: 'x', path: 'b.txt', commitSha: 'f'.repeat(40) }]),
    ).toEqual(new Set(['x']));
  });

  it('outdates every earlier thread once the head has no diff left', async () => {
    expect(
      await outdatedThreads({
        gitDir,
        baseSha,
        mergeBase: null,
        headSha,
        threads: [{ id: 'b', path: 'b.txt', commitSha: first, baseSha }],
      }),
    ).toEqual(new Set(['b']));
  });
});
