import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };

const LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
const lines = (edits: Record<number, string>) =>
  `${LINES.map((line, i) => edits[i] ?? line).join('\n')}\n`;

/** A running app with an owner and the branches `main ← a ← b ← c`, each changing its own file, for suites that need stacks. */
export async function stackFixtures(
  label: string,
  env: Record<string, string> = {},
) {
  const { app, origin } = await startApp(env);
  const stamp = Date.now();
  const username = `${label}${stamp}`;
  const owner: Account = { ...(await signUp(app, username)), username };
  const work = mkdtempSync(path.join(tmpdir(), `ghost-e2e-${label}-`));
  let repos = 0;

  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=E2E',
        '-c',
        'user.email=e2e@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: work, encoding: 'utf8' },
    ).trim();
  const commitOn = (
    branch: string,
    from: string,
    files: Record<string, string>,
  ) => {
    git('checkout', '-q', '-B', branch, from);
    for (const [file, text] of Object.entries(files))
      writeFileSync(path.join(work, file), text);
    git('add', '-A');
    git('commit', '-q', '-m', `${branch}: ${Object.keys(files).join(', ')}`);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(work, 'one.txt'), lines({}));
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  commitOn('a', 'main', { 'one.txt': lines({ 0: 'one by a' }) });
  commitOn('b', 'a', { 'two.txt': 'two\n' });
  commitOn('c', 'b', { 'three.txt': 'three\n' });

  const api = () => request(app.getHttpServer());
  const url = (repo: string) =>
    `${origin.replace('://', `://${owner.username}:${owner.key}@`)}/${owner.username}/${repo}.git`;
  // The server runs in this process, so a push must not block the event loop.
  const push = (repo: string, ...refspecs: string[]) =>
    promisify(execFile)('git', ['push', '-q', '-f', url(repo), ...refspecs], {
      cwd: work,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  const pulls = (repo: string, suffix = '') =>
    `/api/repositories/${owner.username}/${repo}/pulls${suffix}`;
  const stacksPath = (repo: string, suffix = '') =>
    `/api/repositories/${owner.username}/${repo}/stacks${suffix}`;
  const open = (repo: string, head: string, base: string, draft = false) =>
    api()
      .post(pulls(repo))
      .set('cookie', owner.cookie)
      .send({ title: `Land ${head}`, head, base, draft })
      .expect(201);
  const repository = async () => {
    const name = `tower${++repos}`;
    await api()
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name, visibility: 'public' })
      .expect(201);
    await push(name, 'main', 'a', 'b', 'c');
    return name;
  };
  /** A repository with #1 a→main, #2 b→a and #3 c→b, not yet stacked. */
  const chain = async () => {
    const repo = await repository();
    await open(repo, 'a', 'main');
    await open(repo, 'b', 'a');
    await open(repo, 'c', 'b');
    return repo;
  };
  /** The same chain, with the first `count` requests stacked through the GitHub-compatible route. */
  const stacked = async (count = 3) => {
    const repo = await chain();
    await api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks`)
      .set('authorization', `token ${owner.key}`)
      .send({ pull_requests: [1, 2, 3].slice(0, count) })
      .expect(201);
    return repo;
  };
  /** Stacks `numbers` through the GitHub-compatible route, bottom first. */
  const stack = (repo: string, numbers: number[]) =>
    api()
      .post(`/api/v3/repos/${owner.username}/${repo}/stacks`)
      .set('authorization', `token ${owner.key}`)
      .send({ pull_requests: numbers })
      .expect(201);
  const mainTip = async (repo: string) =>
    (
      await promisify(execFile)('git', [
        'ls-remote',
        url(repo),
        'refs/heads/main',
      ])
    ).stdout.split('\t')[0]!;
  const close = async () => {
    await app.close();
    rmSync(work, { recursive: true, force: true });
  };

  return {
    app: app as INestApplication,
    owner,
    api,
    git,
    push,
    pulls,
    stacksPath,
    open,
    chain,
    stacked,
    repository,
    stack,
    mainTip,
    commitOn,
    close,
  };
}
