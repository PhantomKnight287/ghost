import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { landingCommit } from './landing-commit.js';

describe('landingCommit', () => {
  let root: string;
  let gitDir: string;
  let git: (...args: string[]) => string;
  let base: string;
  let head: string;

  const commit = (name: string) => {
    writeFileSync(path.join(root, name), `${name}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', name);
    return git('rev-parse', 'HEAD');
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ghost-landing-'));
    gitDir = path.join(root, '.git');
    const env = { ...process.env };
    delete env.GIT_DIR;
    git = (...args) =>
      execFileSync('git', args, { cwd: root, encoding: 'utf8', env }).trim();
    execFileSync('git', ['init', '-q', '-b', 'main', root]);
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
    base = commit('base');
    git('checkout', '-q', '-b', 'feature');
    commit('one');
    head = commit('two');
    git('checkout', '-q', 'main');
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('is the merge commit that brought the head in', async () => {
    const before = commit('elsewhere');
    git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
    const merged = git('rev-parse', 'HEAD');

    expect(
      await landingCommit({ gitDir, head, tip: merged, since: before }),
    ).toBe(merged);
  });

  it('is the head itself after a fast-forward', async () => {
    git('merge', '-q', '--ff-only', 'feature');

    expect(await landingCommit({ gitDir, head, tip: head, since: base })).toBe(
      head,
    );
  });

  it('finds the landing among later commits without a range', async () => {
    commit('elsewhere');
    git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
    const merged = git('rev-parse', 'HEAD');
    commit('after one');
    const tip = commit('after two');

    expect(await landingCommit({ gitDir, head, tip })).toBe(merged);
  });

  it('is null while the tip does not contain the head', async () => {
    const tip = commit('elsewhere');

    expect(await landingCommit({ gitDir, head, tip, since: base })).toBeNull();
  });

  it('is null when the head had landed before the range', async () => {
    git('merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
    const merged = git('rev-parse', 'HEAD');
    const tip = commit('after');

    expect(
      await landingCommit({ gitDir, head, tip, since: merged }),
    ).toBeNull();
  });

  it('throws rather than answer for a head it cannot read', async () => {
    const tip = commit('elsewhere');

    await expect(
      landingCommit({ gitDir, head: '1'.repeat(40), tip }),
    ).rejects.toThrow();
  });
});
