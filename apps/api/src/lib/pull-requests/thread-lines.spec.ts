import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseHunks } from '../git/diff/diff.js';
import { movedLine, threadLines } from './thread-lines.js';

describe('movedLine', () => {
  const hunks = parseHunks(
    '@@ -2,3 +2,4 @@\n two\n-three\n+3\n+3.5\n four\n@@ -10,1 +11,0 @@\n-ten\n',
  );

  it('keeps lines before every change and shifts those after it', () => {
    expect(movedLine(hunks, 1)).toBe(1);
    expect(movedLine(hunks, 4)).toBe(5);
    expect(movedLine(hunks, 7)).toBe(8);
    expect(movedLine(hunks, 12)).toBe(12);
  });

  it('loses a line that was changed or removed', () => {
    expect(movedLine(hunks, 3)).toBeNull();
    expect(movedLine(hunks, 10)).toBeNull();
  });
});

describe('threadLines', () => {
  let root: string;
  let shas: string[];
  const file = 'dir/a b é.txt';

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-lines-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    execFileSync('mkdir', [path.join(root, 'dir')]);
    shas = ['old\n', 'old\nnew\n', 'top\nold\nnew\n', 'top\nold\nnewer\n'].map(
      (content, index) => {
        writeFileSync(path.join(root, file), content);
        git('add', '-A');
        git('commit', '-q', '-m', `${index}`);
        return git('rev-parse', 'HEAD');
      },
    );
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const thread = {
    id: 't',
    path: file,
    side: 'additions' as const,
    line: 2,
  };
  const lines = (to: number, over = {}) =>
    threadLines({
      gitDir: path.join(root, '.git'),
      from: shas[0]!,
      to: shas[to]!,
      threads: [{ ...thread, commitSha: shas[1]!, baseSha: shas[0]!, ...over }],
    });

  it('leaves a thread on the commit it was made on where it is', async () => {
    expect(await lines(1)).toEqual(new Map([['t', 2]]));
  });

  it('follows its line when lines are added above', async () => {
    expect(await lines(2)).toEqual(new Map([['t', 3]]));
  });

  it('drops it once its line is rewritten, or its commit is gone', async () => {
    expect(await lines(3)).toEqual(new Map());
    expect(await lines(2, { commitSha: 'f'.repeat(40) })).toEqual(new Map());
  });

  it('places the old side by the base it was read at', async () => {
    const deletion = { side: 'deletions', line: 1 };
    expect(await lines(2, deletion)).toEqual(new Map([['t', 1]]));
    expect(await lines(2, { ...deletion, baseSha: null })).toEqual(new Map());
  });
});
