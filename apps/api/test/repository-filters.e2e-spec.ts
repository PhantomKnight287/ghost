import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { json } from 'node:stream/consumers';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { hasBackends, signUp, startApp } from './harness.js';

type Account = Awaited<ReturnType<typeof signUp>> & { username: string };
type Filters = Record<string, string | number>;

/** What a listing of repositories, and the inbox, can be narrowed by. */
describe.skipIf(!hasBackends)('repository and notification filters', () => {
  let app: INestApplication;
  let ada: Account;
  let bob: Account;
  let work: string;
  /** What the stand-in for zoekt holds, a file each. */
  const indexed: string[] = [];
  const zoekt = createServer(async (incoming, response) => {
    const { Q } = (await json(incoming)) as { Q: string };
    const [, scope] = /r:\^\(?([\w|]+)\)?\$/.exec(Q) ?? [];
    response.end(
      JSON.stringify({
        Result: {
          MatchCount: 1,
          Files: indexed
            .filter(
              (id) =>
                // As zoekt does for a query that closes the scope's bracket.
                Q.includes(') or (') || !scope || scope.split('|').includes(id),
            )
            .map((Repository) => ({
              Repository,
              FileName: 'a.ts',
              Version: 'c0ffee',
              Language: 'TypeScript',
              Score: 1,
              LineMatches: [],
            })),
        },
      }),
    );
  });
  const stamp = Date.now();
  const api = () => request(app.getHttpServer());

  const listing = async (at: string, query: Filters, who?: Account) => {
    const { body } = await api()
      .get(at)
      .query(query)
      .set('cookie', who?.cookie ?? '')
      .expect(200);
    return body as {
      repositories: {
        slug: string;
        visibility: string;
        starCount: number;
        language: string | null;
      }[];
      nextCursor: string | null;
      languages: string[];
    };
  };
  const slugs = async (...args: Parameters<typeof listing>) =>
    (await listing(...args)).repositories.map(({ slug }) => slug);
  const own = (query: Filters, who: Account | undefined = ada) =>
    slugs(`/api/repositories/${ada.username}`, query, who);
  const search = (query: Filters, who?: Account) =>
    slugs(
      '/api/search/repositories',
      { ...query, q: `org:${ada.username} ${query.q ?? ''}` },
      who,
    );
  const inbox = async (query: Filters = {}) => {
    const { body } = await api()
      .get('/api/notifications')
      .query(query)
      .set('cookie', ada.cookie)
      .expect(200);
    return body as {
      notifications: { unread: boolean; thread: { title: string } }[];
      repositories: { name: string; count: number }[];
    };
  };
  const titles = async (query?: Filters) =>
    (await inbox(query)).notifications.map(({ thread }) => thread.title).sort();

  beforeAll(async () => {
    await new Promise<void>((resolve) => zoekt.listen(0, '127.0.0.1', resolve));
    const { port } = zoekt.address() as AddressInfo;
    const started = await startApp({ ZOEKT_URL: `http://127.0.0.1:${port}` });
    app = started.app;
    const account = async (name: string) => {
      const username = `${name}${stamp}`;
      return { ...(await signUp(app, username)), username };
    };
    ada = await account('rfada');
    bob = await account('rfbob');
    const create = (who: Account, name: string, visibility = 'public') =>
      api()
        .post('/api/repositories')
        .set('cookie', who.cookie)
        .send({ name, visibility })
        .expect(201);
    await create(bob, 'lens');
    await create(ada, 'web');
    await create(ada, 'cli');
    await create(ada, 'notes', 'private');
    await api()
      .post(`/api/repositories/${bob.username}/lens/fork`)
      .set('cookie', ada.cookie)
      .send({ name: 'lens', visibility: 'public' })
      .expect(201);

    work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-repos-'));
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
        { cwd: work },
      );
    git('init', '-q', '-b', 'main');
    for (const [repo, file] of [
      ['cli', 'main.go'],
      ['notes', 'notes.py'],
      ['web', 'index.ts'],
    ]) {
      git('checkout', '-q', '--orphan', repo);
      writeFileSync(path.join(work, file), `${'x = 1\n'.repeat(50)}`);
      // Less of it than of the rest, so never the main language.
      writeFileSync(path.join(work, 'style.css'), 'a {}\n');
      git('add', '.');
      git('commit', '-q', '-m', 'first');
      // The server runs in this process, so the push must not block the event loop.
      await promisify(execFile)(
        'git',
        [
          'push',
          '-q',
          `${started.origin.replace('://', `://${ada.username}:${ada.key}@`)}/${ada.username}/${repo}.git`,
          // One whose default branch has another name.
          `${repo}:${repo === 'notes' ? 'trunk' : 'main'}`,
        ],
        { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      );
      git('rm', '-rqf', '.');
    }
    for (const [who, repo] of [
      [ada, 'cli'],
      [bob, 'cli'],
      [bob, 'web'],
    ] as const)
      await api()
        .post(`/api/repositories/${ada.username}/${repo}/star`)
        .set('cookie', who.cookie)
        .expect((response) => expect(response.ok).toBe(true));

    const issue = (repo: string, title: string, body: object) =>
      api()
        .post(`/api/repositories/${ada.username}/${repo}/issues`)
        .set('cookie', bob.cookie)
        .send({ title, ...body })
        .expect(201);
    for (const repo of ['cli', 'web'])
      await api()
        .put(`/api/repositories/${ada.username}/${repo}/subscription`)
        .set('cookie', ada.cookie)
        .send({ level: 'all' });
    await issue('cli', 'Watched', {});
    await issue('cli', 'Mentioned', { body: `@${ada.username} look` });
    await issue('web', 'Mentioned too', { body: `@${ada.username} look` });
    await vi.waitFor(
      async () => expect((await inbox()).notifications).toHaveLength(3),
      { timeout: 30_000, interval: 250 },
    );
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    zoekt.close();
    if (work) rmSync(work, { recursive: true, force: true });
  });

  it('keeps sources or forks', async () => {
    expect(await own({ type: 'fork' })).toEqual(['lens']);
    expect(await own({ type: 'source', sort: 'name' })).toEqual([
      'cli',
      'notes',
      'web',
    ]);
  });

  it('counts languages on a push, and keeps one by its main language', async () => {
    // HEAD moves to a branch not called main once the repository is opened, which is when its languages are counted.
    await api()
      .get(`/api/repositories/${ada.username}/notes/languages`)
      .set('cookie', ada.cookie)
      .expect(200);
    await vi.waitFor(
      async () =>
        expect(
          (await listing(`/api/repositories/${ada.username}`, {}, ada))
            .languages,
        ).toEqual(['Go', 'Python', 'TypeScript']),
      { timeout: 10_000, interval: 250 },
    );
    expect(await own({ language: 'go' })).toEqual(['cli']);
    expect(await own({ language: 'CSS' })).toEqual([]);
    const { repositories, languages } = await listing(
      `/api/repositories/${ada.username}`,
      { language: 'Go' },
      ada,
    );
    expect(repositories[0].language).toBe('Go');
    expect(languages).toContain('TypeScript');
  });

  it('sorts by name, stars and the last push, either way', async () => {
    expect(await own({ sort: 'name' })).toEqual([
      'cli',
      'lens',
      'notes',
      'web',
    ]);
    expect(await own({ sort: 'name', direction: 'desc' })).toEqual([
      'web',
      'notes',
      'lens',
      'cli',
    ]);
    expect((await own({ sort: 'stars' })).slice(0, 2)).toEqual(['cli', 'web']);
    expect((await own({ type: 'source' }))[0]).toBe('web');
  });

  it.each(['name', 'stars', 'updated'])('pages through %s', async (sort) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await listing(
        `/api/repositories/${ada.username}`,
        { sort, limit: 1, ...(cursor && { cursor }) },
        ada,
      );
      seen.push(...page.repositories.map(({ slug }) => slug));
      cursor = page.nextCursor;
    } while (cursor && seen.length < 10);
    expect(seen).toEqual(await own({ sort }));
  });

  it('shows private repositories, and their languages, only to those who can see them', async () => {
    expect(await search({ visibility: 'private' }, ada)).toEqual(['notes']);
    expect(await search({ sort: 'name' }, ada)).toContain('notes');
    for (const who of [bob, undefined]) {
      expect(await search({ visibility: 'private' }, who)).toEqual([]);
      expect(await search({ sort: 'name' }, who)).toEqual([
        'cli',
        'lens',
        'web',
      ]);
      for (const at of [
        '/api/search/repositories',
        `/api/repositories/${ada.username}`,
      ])
        expect(
          (await listing(at, { q: `org:${ada.username}` }, who)).languages,
        ).not.toContain('Python');
    }
  });

  it('takes a repository by its full name', async () => {
    expect(
      await slugs('/api/search/repositories', {
        q: `repo:${ada.username}/web`,
      }),
    ).toEqual(['web']);
  });

  it.each([
    { type: 'archived' },
    { sort: 'size' },
    { visibility: 'secret' },
    { direction: 'up' },
  ])('refuses %o', async (query) => {
    await api().get('/api/search/repositories').query(query).expect(400);
  });

  it('narrows a search of all code to one repository, and counts only public ones', async () => {
    const { body } = await api()
      .get(`/api/repositories/${ada.username}`)
      .set('cookie', ada.cookie)
      .expect(200);
    indexed.push(
      ...(body.repositories as { id: string }[]).map(({ id }) => id),
    );
    const find = async (q: string) => {
      const { body } = await api()
        .get('/api/search/code')
        .query({ q })
        .set('cookie', ada.cookie)
        .expect(200);
      return {
        found: (body.files as { repository: { slug: string } }[])
          .map(({ repository }) => repository.slug)
          .sort(),
        repositories: body.facets.repositories,
      };
    };
    const named = (...slugs: string[]) =>
      slugs.map((slug) => ({ name: `${ada.username}/${slug}`, count: 1 }));

    const all = await find('x');
    expect(all.found).toEqual(['cli', 'lens', 'web']);
    expect(all.repositories).toHaveLength(3);
    expect(all.repositories).toEqual(
      expect.arrayContaining(named('cli', 'lens', 'web')),
    );
    expect(await find(`x repo:${ada.username}/cli`)).toEqual({
      found: ['cli'],
      repositories: named('cli'),
    });
    expect(await find(`x) or (y repo:${ada.username}/cli`)).toEqual({
      found: ['cli'],
      repositories: named('cli'),
    });
    for (const hidden of ['notes', 'nothing'])
      expect(await find(`x repo:${ada.username}/${hidden}`)).toEqual({
        found: [],
        repositories: [],
      });
  });

  it('narrows the inbox to a repository or a reason, and says which repositories there are', async () => {
    const cli = `${ada.username}/cli`;
    expect(await titles({ repository: cli })).toEqual(['Mentioned', 'Watched']);
    expect(await titles({ reason: 'mentioned' })).toEqual([
      'Mentioned',
      'Mentioned too',
    ]);
    expect(await titles({ reason: 'participating' })).toEqual([
      'Mentioned',
      'Mentioned too',
    ]);
    expect(await titles({ reason: 'assigned' })).toEqual([]);
    expect(await titles({ repository: cli, reason: 'mentioned' })).toEqual([
      'Mentioned',
    ]);
    expect((await inbox({ repository: cli })).repositories).toEqual([
      { name: cli, count: 2 },
      { name: `${ada.username}/web`, count: 1 },
    ]);
    await api()
      .get('/api/notifications?repository=cli')
      .set('cookie', ada.cookie)
      .expect(400);
  });

  it('marks only what the filter keeps as read', async () => {
    const read = (query: Filters) =>
      api()
        .post('/api/notifications/read')
        .query(query)
        .set('cookie', ada.cookie)
        .expect(204);
    await read({ repository: `${ada.username}/cli`, reason: 'mentioned' });
    expect(await titles({ unread: 'true' })).toEqual([
      'Mentioned too',
      'Watched',
    ]);
    await read({});
    expect(await titles({ unread: 'true' })).toEqual([]);
  });
});
