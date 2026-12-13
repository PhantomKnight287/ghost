import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasBackends, signUp, startApp } from './harness.js';

type FileRow = { path: string; blobs: string; viewerViewedState: string };

describe.skipIf(!hasBackends)('viewed files of a pull request', () => {
  let app: INestApplication;
  let origin: string;
  let user: { cookie: string; key: string };
  let work: string;
  let repo: string;
  let number: number;
  const owner = `viewed${Date.now()}`;
  const spaced = 'dir/a b é.ts';

  const api = () => request(app.getHttpServer());
  const pulls = () => `/api/repositories/${owner}/${repo}/pulls`;
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
      { cwd: work, encoding: 'utf8' },
    ).trim();
  // The server runs in this process, so anything that talks to it must not block the event loop.
  const push = (...refs: string[]) =>
    promisify(execFile)(
      'git',
      [
        'push',
        '-q',
        `${origin.replace('://', `://${owner}:${user.key}@`)}/${owner}/${repo}.git`,
        ...refs,
      ],
      { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    );
  const write = (name: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(work, name)), { recursive: true });
    writeFileSync(path.join(work, name), content);
  };
  const files = async (cookie = user.cookie) =>
    (
      await api()
        .get(`${pulls()}/${number}/files`)
        .set('cookie', cookie)
        .expect(200)
    ).body.files as FileRow[];
  const states = async (cookie = user.cookie) =>
    Object.fromEntries(
      (await files(cookie)).map((file) => [file.path, file.viewerViewedState]),
    );
  const mark = (body: { path: string; blobs?: string }) =>
    api()
      .put(`${pulls()}/${number}/viewed-files`)
      .set('cookie', user.cookie)
      .send(body);

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    user = await signUp(app, owner);
    repo = (
      await api()
        .post('/api/repositories')
        .set('cookie', user.cookie)
        .send({ name: 'viewed', visibility: 'public' })
        .expect(201)
    ).body.slug;
    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-viewed-'));
    git('init', '-q', '-b', 'main');
    write('keep.txt', 'one\n');
    write('gone.txt', 'bye\n');
    write('indent.txt', 'a\nb\n');
    write('logo.bin', Buffer.from([0, 1, 2, 3]));
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    git('checkout', '-q', '-b', 'feature');
    write('keep.txt', 'one\ntwo\n');
    write(spaced, 'export {};\n');
    git('rm', '-q', 'gone.txt');
    write('indent.txt', '  a\n  b\n');
    write('logo.bin', Buffer.from([0, 9, 2, 3]));
    git('add', '.');
    git('commit', '-q', '-m', 'feature');
    await push('main', 'feature');
    number = (
      await api()
        .post(pulls())
        .set('cookie', user.cookie)
        .send({ title: 'Feature', base: 'main', head: 'feature' })
        .expect(201)
    ).body.number;
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it("starts every file UNVIEWED, and reports each file's blobs", async () => {
    const rows = await files();
    expect(rows.map((file) => file.path).sort()).toEqual(
      ['dir/a b é.ts', 'gone.txt', 'indent.txt', 'keep.txt', 'logo.bin'].sort(),
    );
    for (const file of rows) {
      expect(file.viewerViewedState).toBe('UNVIEWED');
      expect(file.blobs).toMatch(
        /^[0-7]{6}:[0-9a-f]{40}\.\.[0-7]{6}:[0-9a-f]{40}$/,
      );
    }
  });

  it('marks a file VIEWED and leaves the others', async () => {
    const blobs = (await files()).find(
      (file) => file.path === 'keep.txt',
    )!.blobs;
    await mark({ path: 'keep.txt', blobs }).expect(204);
    expect(await states()).toEqual({
      'keep.txt': 'VIEWED',
      [spaced]: 'UNVIEWED',
      'gone.txt': 'UNVIEWED',
      'indent.txt': 'UNVIEWED',
      'logo.bin': 'UNVIEWED',
    });
  });

  it('marks a path with spaces, a deleted file and a binary file', async () => {
    await mark({ path: spaced }).expect(204);
    await mark({ path: 'gone.txt' }).expect(204);
    await mark({ path: 'logo.bin' }).expect(204);
    expect(await states()).toMatchObject({
      [spaced]: 'VIEWED',
      'gone.txt': 'VIEWED',
      'logo.bin': 'VIEWED',
    });
    await api()
      .delete(`${pulls()}/${number}/viewed-files?path=dir%2Fa%20b%20%C3%A9.ts`)
      .set('cookie', user.cookie)
      .expect(204);
    expect((await states())[spaced]).toBe('UNVIEWED');
  });

  it('marking twice keeps one mark', async () => {
    await mark({ path: 'keep.txt' }).expect(204);
    await mark({ path: 'keep.txt' }).expect(204);
    expect((await states())['keep.txt']).toBe('VIEWED');
  });

  it('another reviewer sees their own state', async () => {
    const other = await signUp(app, `${owner}x`);
    expect(Object.values(await states(other.cookie))).toEqual([
      'UNVIEWED',
      'UNVIEWED',
      'UNVIEWED',
      'UNVIEWED',
      'UNVIEWED',
    ]);
  });

  it('refuses a path not in the diff with 422', async () => {
    await mark({ path: 'nope.txt' }).expect(422);
    await api()
      .delete(`${pulls()}/${number}/viewed-files?path=nope.txt`)
      .set('cookie', user.cookie)
      .expect(422);
  });

  it('signed out, every file reads UNVIEWED', async () => {
    const rows = (await api().get(`${pulls()}/${number}/files`).expect(200))
      .body.files as FileRow[];
    expect(rows).toHaveLength(5);
    expect(rows.every((file) => file.viewerViewedState === 'UNVIEWED')).toBe(
      true,
    );
  });

  it('refuses a signed-out mark with 401', async () => {
    await api()
      .put(`${pulls()}/${number}/viewed-files`)
      .send({ path: 'keep.txt' })
      .expect(401);
  });

  it('a push that changes the file dismisses its mark, and only its mark', async () => {
    await mark({ path: 'keep.txt' }).expect(204);
    await mark({ path: 'gone.txt' }).expect(204);
    write('keep.txt', 'one\ntwo\nthree\n');
    git('commit', '-q', '-am', 'more');
    await push('feature');
    const now = await states();
    expect(now['keep.txt']).toBe('DISMISSED');
    expect(now['gone.txt']).toBe('VIEWED');
  });

  it('a mark made with the blobs the page showed reads DISMISSED once the head moved', async () => {
    const shown = (await files()).find(
      (file) => file.path === 'keep.txt',
    )!.blobs;
    write('keep.txt', 'one\ntwo\nthree\nfour\n');
    git('commit', '-q', '-am', 'again');
    await push('feature');
    await mark({ path: 'keep.txt', blobs: shown }).expect(204);
    expect((await states())['keep.txt']).toBe('DISMISSED');
  });

  it('whitespace=ignore leaves a whitespace-only file out of the patch', async () => {
    const patch = (query: string) =>
      api()
        .get(`${pulls()}/${number}/patch?path=indent.txt${query}`)
        .set('cookie', user.cookie);
    expect((await patch('').expect(200)).text).toContain('+  a');
    expect((await patch('&whitespace=ignore').expect(200)).text).toBe('');
  });

  it('rejects another whitespace value with 400', async () => {
    await api()
      .get(`${pulls()}/${number}/patch?whitespace=all`)
      .set('cookie', user.cookie)
      .expect(400);
  });

  it('serves a patch pinned to the listed range until the head moves, then 409', async () => {
    const { from, to } = (
      await api()
        .get(`${pulls()}/${number}/files`)
        .set('cookie', user.cookie)
        .expect(200)
    ).body as { from: string; to: string };
    const patch = () =>
      api()
        .get(`${pulls()}/${number}/patch?path=keep.txt&from=${from}&to=${to}`)
        .set('cookie', user.cookie);
    expect((await patch().expect(200)).text).toContain('+two');

    write('keep.txt', 'one\ntwo\nthree\nfour\nfive\n');
    git('commit', '-q', '-am', 'moved');
    await push('feature');
    await patch().expect(409);
  });

  it('keeps its files markable once deleting the head branch closes it', async () => {
    await push(':feature');
    // the push closes the request once it is recorded, at the head it deleted
    for (let attempt = 0; attempt < 50; attempt++) {
      const { body } = await api()
        .get(`${pulls()}/${number}`)
        .set('cookie', user.cookie)
        .expect(200);
      if (body.state === 'closed') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect((await files()).map((file) => file.path)).toContain('keep.txt');
    await mark({ path: 'keep.txt' }).expect(204);
  });
});
