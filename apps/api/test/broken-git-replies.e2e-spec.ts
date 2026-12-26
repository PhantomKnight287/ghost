import { ChildProcess, execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { PackProcessService } from '../src/services/git/pack-process/pack-process.service.js';
import { hasBackends, signUp, startApp } from './harness.js';

describe.skipIf(!hasBackends)('git replies that break off', () => {
  let app: INestApplication;
  let origin: string;
  let work: string;
  let remote: string;
  const username = `broken${Date.now()}`;

  // The server runs in this process, so git must not block the event loop. A hang fails here, not at the suite's own timeout.
  const git = (...args: string[]) =>
    promisify(execFile)(
      'git',
      ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
      {
        cwd: work,
        timeout: 20_000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
    );
  const commit = async (contents: Buffer | string) => {
    writeFileSync(path.join(work, 'a.bin'), contents);
    await git('add', '.');
    await git('commit', '-q', '-m', 'change');
    return (await git('rev-parse', 'HEAD')).stdout.trim();
  };

  beforeAll(async () => {
    ({ app, origin } = await startApp());
    const owner = await signUp(app, username);
    await request(app.getHttpServer())
      .post('/api/repositories')
      .set('cookie', owner.cookie)
      .send({ name: 'replies', visibility: 'public' })
      .expect(201);
    remote = `${origin.replace('://', `://${username}:${owner.key}@`)}/${username}/replies.git`;
    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-broken-'));
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    // random, so no compression keeps the clone below from filling every buffer on its way
    await commit(randomBytes(32 << 20));
    await git('push', '-q', remote, 'main');
  });

  afterAll(async () => {
    rmSync(work, { recursive: true, force: true });
    await app.close();
  });

  it('ends a push whose reply fails, and keeps what it pushed', async () => {
    const packs = app.get(PackProcessService, { strict: false });
    const receive = packs.streamReceivePack.bind(packs);
    vi.spyOn(packs, 'streamReceivePack').mockImplementationOnce((options) =>
      receive({
        ...options,
        input: new Readable({
          read() {
            this.destroy(new Error('the spool is gone'));
          },
        }),
      }),
    );
    const pushed = await commit('after the reply broke');

    await expect(git('push', '-q', remote, 'main')).rejects.toMatchObject({
      killed: false,
    });

    const { stdout } = await git('ls-remote', remote, 'refs/heads/main');
    expect(stdout).toContain(pushed);
    // Read from the pushed objects, which the git that broke never unpacked.
    await vi.waitFor(async () => {
      const events = await app
        .get<Database>(DATABASE, { strict: false })
        .select({ payload: schema.outboxEvent.payload })
        .from(schema.outboxEvent)
        .where(eq(schema.outboxEvent.type, 'push'));
      expect(events).toContainEqual({
        payload: expect.objectContaining({
          after: pushed,
          commits: [expect.objectContaining({ sha: pushed })],
        }),
      });
    }, 5000);
  });

  it('stops git when a client goes away in the middle of a clone', async () => {
    const { stdout } = await git('ls-remote', remote, 'refs/heads/main');
    const want = `want ${stdout.slice(0, 40)}\n`;
    const client = new AbortController();
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');

    const response = await fetch(
      `${origin}/${username}/replies.git/git-upload-pack`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-git-upload-pack-request' },
        body: `${(want.length + 4).toString(16).padStart(4, '0')}${want}00000009done\n`,
        signal: client.signal,
      },
    );
    await response.body?.getReader().read();
    expect(kill).not.toHaveBeenCalled();
    client.abort();

    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith('SIGTERM'));
    kill.mockRestore();
  });
});
