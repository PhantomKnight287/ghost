import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Database, schema } from '@ghost/db';
import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { hasBackends, signUp, startApp } from './harness.js';

type Account = { cookie: string; key: string; userId: string };
type Node = { __typename: string; createdAt?: string; [key: string]: unknown };

/** GitHub's timeline over Ghost's own: one pull request carrying one item of each kind Ghost records. */
describe.skipIf(!hasBackends)(
  'the GitHub timeline',
  { timeout: 60_000 },
  () => {
    let app: INestApplication;
    let origin: string;
    let owner: Account;
    let reviewer: Account;
    let work: string;
    const username = `ghtl${Date.now()}`;
    const reviewerName = `${username}r`;
    const repo = `${username}/tl`;
    /** The pull request with every kind of item, and the one moved off a deleted base. */
    let busy: number;
    let moved: number;
    let moved_: number;
    let movedStack: number;
    let issue: number;
    let stackNumber: number;
    let stackId: number;

    const api = () => request(app.getHttpServer());
    const v3 = (
      method: 'get' | 'post' | 'patch' | 'put' | 'delete',
      at: string,
    ) =>
      api()
        [method](`/api/v3/repos/${repo}${at}`)
        .set('authorization', `token ${owner.key}`);
    const graphql = (query: string, token?: string) => {
      const call = api().post('/api/graphql').send({ query });
      return token ? call.set('authorization', `token ${token}`) : call;
    };
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=E2E', '-c', 'user.email=e2e@example.com', ...args],
        { cwd: work, encoding: 'utf8' },
      ).trim();
    // The server runs in this process, so a push must not block the event loop.
    const push = (...refs: string[]) =>
      promisify(execFile)(
        'git',
        [
          'push',
          '-q',
          `${origin.replace('://', `://${username}:${owner.key}@`)}/${repo}.git`,
          ...refs,
        ],
        { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      );
    const branch = async (name: string, from: string) => {
      git('checkout', '-q', '-B', name, from);
      writeFileSync(path.join(work, `${name}.txt`), `${name}\n`);
      git('add', `${name}.txt`);
      git('commit', '-q', '-m', `add ${name}`);
      await push(name);
      git('checkout', '-q', 'main');
    };
    const open = async (head: string, base: string) =>
      (await v3('post', '/pulls').send({ title: head, head, base }).expect(201))
        .body.number as number;
    const settled = async (check: () => Promise<boolean>) => {
      for (let attempt = 0; attempt < 50 && !(await check()); attempt++)
        await new Promise((resolve) => setTimeout(resolve, 100));
    };
    const items = async (
      number: number,
      fields: string,
      args = 'first: 100',
      kind = 'pullRequest',
      token = owner.key,
    ) =>
      (
        await graphql(
          `{ repository(owner: "${username}", name: "tl") { ${kind}(number: ${number}) { timelineItems(${args}) { totalCount filteredCount pageCount pageInfo { hasNextPage endCursor } nodes { __typename ${fields} } } } } }`,
          token,
        ).expect(200)
      ).body;

    beforeAll(async () => {
      ({ app, origin } = await startApp());
      owner = await signUp(app, username);
      reviewer = await signUp(app, reviewerName);
      await api()
        .post('/api/repositories')
        .set('cookie', owner.cookie)
        .send({ name: 'tl', visibility: 'public' })
        .expect(201);
      await api()
        .post('/api/repositories')
        .set('cookie', owner.cookie)
        .send({ name: 'tl-secret', visibility: 'private' })
        .expect(201);
      await api()
        .put(`/api/repositories/${repo}/collaborators/${reviewerName}`)
        .set('cookie', owner.cookie)
        .send({ role: 'write' })
        .expect(200);
      const invitation = (
        await api()
          .get('/api/invitations')
          .set('cookie', reviewer.cookie)
          .expect(200)
      ).body.invitations[0];
      await api()
        .post(`/api/invitations/${invitation.id}/accept`)
        .set('cookie', reviewer.cookie)
        .expect(204);

      work = mkdtempSync(path.join(tmpdir(), 'ghost-e2e-timeline-'));
      git('init', '-q', '-b', 'main');
      writeFileSync(path.join(work, 'readme.txt'), 'first\n');
      git('add', '.');
      git('commit', '-q', '-m', 'first');
      await push('main');
      await branch('a', 'main');
      await branch('b', 'a');
      const bottom = await open('a', 'main');
      busy = await open('b', 'a');

      await v3('post', `/issues/${busy}/comments`)
        .send({ body: 'A comment' })
        .expect(201);
      await v3('post', '/labels')
        .send({ name: 'bug', color: 'd73a4a' })
        .expect(201);
      await v3('post', `/issues/${busy}/labels`)
        .send({ labels: ['bug'] })
        .expect(200);
      await v3('delete', `/issues/${busy}/labels/bug`).expect(200);
      await v3('post', `/issues/${busy}/assignees`)
        .send({ assignees: [username] })
        .expect(201);
      await v3('patch', `/pulls/${busy}`)
        .send({ title: 'Renamed' })
        .expect(200);
      await v3('post', `/pulls/${busy}/requested_reviewers`)
        .send({ reviewers: [reviewerName] })
        .expect(201);
      await api()
        .post(`/api/repositories/${repo}/pulls/${busy}/reviews`)
        .set('cookie', reviewer.cookie)
        .send({ state: 'commented', body: 'Looking' })
        .expect(201);
      issue = (
        await v3('post', '/issues')
          .send({ title: 'Mentions it', body: `See #${busy}` })
          .expect(201)
      ).body.number;
      const created = await v3('post', '/stacks')
        .send({ pull_requests: [bottom, busy] })
        .expect(201);
      stackNumber = created.body.number;
      stackId = created.body.id;
      await v3('post', `/stacks/${stackNumber}/unstack`).expect(204);
      await v3('patch', `/pulls/${busy}`).send({ state: 'closed' }).expect(200);
      await v3('patch', `/pulls/${busy}`).send({ state: 'open' }).expect(200);
      git('checkout', '-q', 'b');
      writeFileSync(path.join(work, 'b.txt'), 'b again\n');
      git('commit', '-q', '-am', 'more b');
      await push('b');
      git('commit', '-q', '--amend', '-m', 'more b, amended');
      await push('--force', 'b');
      git('checkout', '-q', 'main');
      await v3('patch', `/pulls/${busy}`).send({ base: 'main' }).expect(200);
      await api()
        .post(`/api/repositories/${repo}/pulls/${busy}/merge`)
        .set('cookie', owner.cookie)
        .send({ method: 'merge' })
        .expect(201);

      // A stack whose base is deleted moves to main, as GitHub does.
      await branch('rel', 'main');
      await branch('r1', 'rel');
      await branch('r2', 'r1');
      moved = await open('r1', 'rel');
      moved_ = moved;
      const above = await open('r2', 'r1');
      movedStack = (
        await v3('post', '/stacks')
          .send({ pull_requests: [moved, above] })
          .expect(201)
      ).body.number;
      await push(':rel');
      await settled(
        async () =>
          (await v3('get', `/pulls/${moved}`).expect(200)).body.base.ref ===
          'main',
      );

      // An issue closed by a pull request in a repository a stranger cannot read.
      const db = app.get<Database>(DATABASE);
      const [target] = await db
        .select({ id: schema.issue.id })
        .from(schema.issue)
        .innerJoin(
          schema.repository,
          eq(schema.repository.id, schema.issue.repositoryId),
        )
        .where(
          and(
            eq(schema.repository.slug, 'tl'),
            eq(schema.repository.ownerId, owner.userId),
            eq(schema.issue.number, issue),
          ),
        );
      await promisify(execFile)(
        'git',
        [
          'push',
          '-q',
          `${origin.replace('://', `://${username}:${owner.key}@`)}/${username}/tl-secret.git`,
          'main',
          'a',
        ],
        { cwd: work, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      );
      await api()
        .post(`/api/repositories/${username}/tl-secret/pulls`)
        .set('cookie', owner.cookie)
        .send({ title: 'A private fix', base: 'main', head: 'a' })
        .expect(201);
      // A label event in a private repository, read only by its owner.
      const secret = (path: string) =>
        api()
          .post(`/api/v3/repos/${username}/tl-secret${path}`)
          .set('authorization', `token ${owner.key}`);
      await secret('/labels')
        .send({ name: 'hush', color: '000000' })
        .expect(201);
      await secret('/issues/1/labels')
        .send({ labels: ['hush'] })
        .expect(200);
      const [closer] = await db
        .select({ id: schema.issue.id })
        .from(schema.issue)
        .innerJoin(
          schema.repository,
          eq(schema.repository.id, schema.issue.repositoryId),
        )
        .where(
          and(
            eq(schema.repository.slug, 'tl-secret'),
            eq(schema.repository.ownerId, owner.userId),
          ),
        );
      // A commit the repository no longer has, as after a force push and a garbage collection.
      const [busyIssue] = await db
        .select({ id: schema.issue.id })
        .from(schema.issue)
        .innerJoin(
          schema.repository,
          eq(schema.repository.id, schema.issue.repositoryId),
        )
        .where(
          and(
            eq(schema.repository.slug, 'tl'),
            eq(schema.repository.ownerId, owner.userId),
            eq(schema.issue.number, busy),
          ),
        );
      await db.insert(schema.issueEvent).values({
        issueId: busyIssue!.id,
        actorId: owner.userId,
        type: 'committed',
        commitSha: 'f'.repeat(40),
        commitMessage: 'vanished',
        commitAuthorName: 'E2E',
      });
      await db.insert(schema.issueEvent).values({
        issueId: target!.id,
        actorId: owner.userId,
        type: 'closed',
        sourceIssueId: closer!.id,
      });
    }, 180_000);

    afterAll(async () => {
      await app?.close();
      if (work) rmSync(work, { recursive: true, force: true });
    });

    describe('GraphQL timelineItems', () => {
      it('lists every item in order with GitHub typenames', async () => {
        const body = await items(
          busy,
          '... on Node { id } createdAt: __typename',
        );
        expect(body.errors).toBeUndefined();
        const timeline = body.data.repository.pullRequest.timelineItems;
        const typenames: string[] = timeline.nodes.map(
          (node: Node) => node.__typename,
        );
        expect(new Set(typenames)).toEqual(
          new Set([
            'IssueComment',
            'LabeledEvent',
            'UnlabeledEvent',
            'AssignedEvent',
            'RenamedTitleEvent',
            'ReviewRequestedEvent',
            'PullRequestReview',
            'CrossReferencedEvent',
            'AddedToStackEvent',
            'RemovedFromStackEvent',
            'ClosedEvent',
            'ReopenedEvent',
            'PullRequestCommit',
            'HeadRefForcePushedEvent',
            'BaseRefChangedEvent',
            'MergedEvent',
          ]),
        );
        expect(timeline.totalCount).toBe(typenames.length);
        expect(timeline.pageCount).toBe(typenames.length);
      });

      it("answers the stack events with GitHub's fields", async () => {
        const busyBody = await items(
          busy,
          '... on AddedToStackEvent { stackId stackNumber actor { login } } ... on RemovedFromStackEvent { stackId stackNumber } ... on BaseRefChangedEvent { previousRefName currentRefName }',
          'first: 100, itemTypes: [ADDED_TO_STACK_EVENT, REMOVED_FROM_STACK_EVENT, BASE_REF_CHANGED_EVENT]',
        );
        expect(busyBody.errors).toBeUndefined();
        expect(
          busyBody.data.repository.pullRequest.timelineItems.nodes,
        ).toEqual([
          {
            __typename: 'AddedToStackEvent',
            stackId: String(stackId),
            stackNumber,
            actor: { login: username },
          },
          {
            __typename: 'RemovedFromStackEvent',
            stackId: String(stackId),
            stackNumber,
          },
          {
            __typename: 'BaseRefChangedEvent',
            previousRefName: 'a',
            currentRefName: 'main',
          },
        ]);
        const movedBody = await items(
          moved,
          '... on BaseRefDeletedEvent { baseRefName } ... on AutomaticBaseChangeSucceededEvent { oldBase newBase }',
          'last: 2',
        );
        expect(
          movedBody.data.repository.pullRequest.timelineItems.nodes,
        ).toEqual([
          { __typename: 'BaseRefDeletedEvent', baseRefName: 'rel' },
          {
            __typename: 'AutomaticBaseChangeSucceededEvent',
            oldBase: 'rel',
            newBase: 'main',
          },
        ]);
      });

      it('filters with itemTypes and pages with after', async () => {
        const filtered = await items(
          busy,
          '',
          'first: 100, itemTypes: [ADDED_TO_STACK_EVENT]',
        );
        expect(
          filtered.data.repository.pullRequest.timelineItems,
        ).toMatchObject({
          filteredCount: 1,
          pageCount: 1,
        });
        const all = (await items(busy, '... on Node { id }')).data.repository
          .pullRequest.timelineItems;
        const seen: string[] = [];
        let after: string | null = null;
        do {
          const page: {
            nodes: Node[];
            pageInfo: { hasNextPage: boolean; endCursor: string };
          } = (
            await items(
              busy,
              '... on Node { id }',
              after ? `first: 2, after: "${after}"` : 'first: 2',
            )
          ).data.repository.pullRequest.timelineItems;
          seen.push(...page.nodes.map((node: Node) => node.__typename));
          after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
        } while (after);
        expect(seen).toEqual(all.nodes.map((node: Node) => node.__typename));
      });

      it('answers an empty page for MENTIONED_EVENT', async () => {
        const body = await items(
          busy,
          '... on MentionedEvent { id }',
          'first: 10, itemTypes: [MENTIONED_EVENT]',
        );
        expect(body.errors).toBeUndefined();
        expect(body.data.repository.pullRequest.timelineItems).toMatchObject({
          filteredCount: 0,
          nodes: [],
        });
      });

      it('answers the issue timeline with IssueTimelineItems only', async () => {
        const body = await items(issue, '', 'first: 100', 'issue');
        expect(body.errors).toBeUndefined();
        expect(
          body.data.repository.issue.timelineItems.nodes.map(
            (node: Node) => node.__typename,
          ),
        ).toEqual(['ClosedEvent']);
      });

      it('hides a private closer', async () => {
        const closerOf = async (token?: string) =>
          (
            await graphql(
              `{ repository(owner: "${username}", name: "tl") { issue(number: ${issue}) { timelineItems(first: 10, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent { closer { __typename } } } } } } }`,
              token,
            ).expect(200)
          ).body.data.repository.issue.timelineItems.nodes[0].closer;
        expect(await closerOf()).toBeNull();
        expect(await closerOf(reviewer.key)).toBeNull();
        expect(await closerOf(owner.key)).toEqual({
          __typename: 'PullRequest',
        });
      });
    });

    describe('REST timeline and events', () => {
      const GENERIC = [
        'actor',
        'commit_id',
        'commit_url',
        'created_at',
        'event',
        'id',
        'node_id',
        'performed_via_github_app',
        'url',
      ];

      it("serves the timeline in GitHub's shapes", async () => {
        const { body } = await v3(
          'get',
          `/issues/${busy}/timeline?per_page=100`,
        ).expect(200);
        const events: string[] = body.map(
          (item: { event: string }) => item.event,
        );
        expect(new Set(events)).toEqual(
          new Set([
            'commented',
            'labeled',
            'unlabeled',
            'assigned',
            'renamed',
            'review_requested',
            'reviewed',
            'cross-referenced',
            'added_to_stack',
            'removed_from_stack',
            'closed',
            'reopened',
            'committed',
            'head_ref_force_pushed',
            'base_ref_changed',
            'merged',
          ]),
        );
        for (const item of body.filter((each: { event: string }) =>
          ['added_to_stack', 'removed_from_stack'].includes(each.event),
        ))
          expect(Object.keys(item).sort()).toEqual(GENERIC);
        expect(
          body.find((item: { event: string }) => item.event === 'labeled'),
        ).toMatchObject({ label: { name: 'bug' }, actor: { login: username } });
        expect(
          body.find((item: { event: string }) => item.event === 'renamed'),
        ).toMatchObject({ rename: { from: 'b', to: 'Renamed' } });
        expect(
          body.find(
            (item: { event: string }) => item.event === 'cross-referenced',
          ),
        ).toMatchObject({
          source: { type: 'issue', issue: { number: issue } },
        });
        expect(
          body.find((item: { event: string }) => item.event === 'commented'),
        ).toMatchObject({ body: 'A comment', user: { login: username } });
        const moved = (
          await v3('get', `/issues/${moved_}/timeline`).expect(200)
        ).body.slice(-2);
        expect(moved.map((item: { event: string }) => item.event)).toEqual([
          'base_ref_deleted',
          'automatic_base_change_succeeded',
        ]);
        for (const item of moved)
          expect(Object.keys(item).sort()).toEqual(GENERIC);
      });

      it('serves a committed item with its git fields, and a force-pushed one without', async () => {
        const committed = (
          await v3('get', `/issues/${busy}/timeline?per_page=100`).expect(200)
        ).body.filter((item: { event: string }) => item.event === 'committed');
        expect(committed.length).toBeGreaterThanOrEqual(2);
        const [kept, gone] = [
          committed.find(
            (item: { message: string }) => item.message === 'more b, amended',
          ),
          committed.find(
            (item: { message: string }) => item.message === 'vanished',
          ),
        ];
        expect(kept).toMatchObject({
          sha: expect.stringMatching(/^[0-9a-f]{40}$/),
          author: {
            name: 'E2E',
            email: 'e2e@example.com',
            date: expect.any(String),
          },
          committer: { name: 'E2E', email: 'e2e@example.com' },
          html_url: expect.stringMatching(/\/commit\/[0-9a-f]{40}$/),
          verification: expect.objectContaining({ verified: false }),
        });
        expect(gone).toMatchObject({
          sha: 'f'.repeat(40),
          message: 'vanished',
          author: { name: 'E2E', email: null, date: null },
          verification: null,
        });
      });

      it("lists only events on /events, and resolves each one's url", async () => {
        const { body } = await v3(
          'get',
          `/issues/${busy}/events?per_page=100`,
        ).expect(200);
        const events: string[] = body.map(
          (item: { event: string }) => item.event,
        );
        for (const left of [
          'commented',
          'reviewed',
          'committed',
          'cross-referenced',
        ])
          expect(events).not.toContain(left);
        expect(events).toContain('added_to_stack');
        for (const item of body) {
          const one = await api()
            .get(new URL(item.url).pathname)
            .set('authorization', `token ${owner.key}`)
            .expect(200);
          expect(one.body).toMatchObject({
            id: item.id,
            event: item.event,
            issue: { number: busy },
          });
        }
        await v3('get', '/issues/events/999999999').expect(404);
      });

      it("lists the repository's events newest first with their issue", async () => {
        const { body } = await v3('get', '/issues/events?per_page=100').expect(
          200,
        );
        const times = body.map(
          (item: { created_at: string }) => item.created_at,
        );
        expect(times).toEqual([...times].sort().reverse());
        expect(body[0]).toMatchObject({
          issue: { number: expect.any(Number) },
        });
      });

      it('pages with per_page and Link', async () => {
        const first = await v3(
          'get',
          `/issues/${busy}/timeline?per_page=2`,
        ).expect(200);
        expect(first.body).toHaveLength(2);
        expect(first.headers.link).toMatch(/rel="next"/);
        const second = await v3(
          'get',
          `/issues/${busy}/timeline?per_page=2&page=2`,
        ).expect(200);
        expect(second.body[0].created_at >= first.body[1].created_at).toBe(
          true,
        );
      });

      it("hides a private closer's commit_id", async () => {
        const closedFor = async (token?: string) => {
          const call = api().get(
            `/api/v3/repos/${repo}/issues/${issue}/events`,
          );
          const { body } = await (token
            ? call.set('authorization', `token ${token}`)
            : call
          ).expect(200);
          return body.find(
            (item: { event: string }) => item.event === 'closed',
          );
        };
        expect((await closedFor()).commit_id).toBeNull();
      });
    });

    describe('what the review found', () => {
      const db = () => app.get<Database>(DATABASE);

      it('reads a private repository timeline with a label event, for its owner', async () => {
        const rest = await api()
          .get(`/api/v3/repos/${username}/tl-secret/issues/1/timeline`)
          .set('authorization', `token ${owner.key}`)
          .expect(200);
        expect(
          rest.body.find((item: { event: string }) => item.event === 'labeled'),
        ).toMatchObject({ label: { name: 'hush', color: '000000' } });
        const { body } = await graphql(
          `{ repository(owner: "${username}", name: "tl-secret") { pullRequest(number: 1) { timelineItems(first: 10) { nodes { ... on LabeledEvent { label { name } } } } } } }`,
          owner.key,
        ).expect(200);
        expect(body.errors).toBeUndefined();
        expect(
          body.data.repository.pullRequest.timelineItems.nodes,
        ).toContainEqual({
          label: { name: 'hush' },
        });
      });

      it('answers 404 for an event GitHub has no kind for', async () => {
        const [opened] = await db()
          .select({ numericId: schema.issueEvent.numericId })
          .from(schema.issueEvent)
          .innerJoin(
            schema.issue,
            eq(schema.issue.id, schema.issueEvent.issueId),
          )
          .innerJoin(
            schema.repository,
            eq(schema.repository.id, schema.issue.repositoryId),
          )
          .where(
            and(
              eq(schema.repository.slug, 'tl'),
              eq(schema.repository.ownerId, owner.userId),
              eq(schema.issueEvent.type, 'opened'),
            ),
          );
        await v3('get', `/issues/events/${opened!.numericId}`).expect(404);
      });

      it("fills a page of the repository's events though newer rows have no GitHub kind", async () => {
        for (const title of ['Newer', 'Newer still', 'Newest'])
          await v3('post', '/issues').send({ title }).expect(201);
        const { body } = await v3('get', '/issues/events?per_page=1').expect(
          200,
        );
        expect(body).toHaveLength(1);
        expect(body[0].event).not.toBe('opened');
      });

      it('answers no commit_id for a closing commit this repository does not hold', async () => {
        const [target] = await db()
          .select({ id: schema.issue.id })
          .from(schema.issue)
          .innerJoin(
            schema.repository,
            eq(schema.repository.id, schema.issue.repositoryId),
          )
          .where(
            and(
              eq(schema.repository.slug, 'tl'),
              eq(schema.repository.ownerId, owner.userId),
              eq(schema.issue.number, issue),
            ),
          );
        await db()
          .insert(schema.issueEvent)
          .values({
            issueId: target!.id,
            actorId: owner.userId,
            type: 'closed',
            commitSha: 'e'.repeat(40),
          });
        const { body } = await v3('get', `/issues/${issue}/events`).expect(200);
        const closed = body.filter(
          (item: { event: string }) => item.event === 'closed',
        );
        expect(
          closed.map((item: { commit_id: unknown }) => item.commit_id),
        ).toEqual([null, null]);
      });

      it('resolves a stack entry through node(id:)', async () => {
        const entry = (
          await graphql(
            `{ repository(owner: "${username}", name: "tl") { pullRequest(number: ${moved}) { stackEntry { id position } } } }`,
            owner.key,
          ).expect(200)
        ).body.data.repository.pullRequest.stackEntry;
        const { body } = await graphql(
          `{ node(id: "${entry.id}") { ... on PullRequestStackEntry { position pullRequest { number } } } }`,
          owner.key,
        ).expect(200);
        expect(body.data.node).toEqual({
          position: entry.position,
          pullRequest: { number: moved },
        });
      });
    });

    describe('stack and stackEntry', () => {
      const stackOf = async (number: number) =>
        (
          await graphql(
            `{ repository(owner: "${username}", name: "tl") { pullRequest(number: ${number}) { stack { id number baseRefName size entries(first: 10) { totalCount nodes { position pullRequest { number } } } } stackEntry { position stack { number } } } } }`,
            owner.key,
          ).expect(200)
        ).body;

      it('answers stack and stackEntry on a stacked request', async () => {
        const body = await stackOf(moved);
        expect(body.errors).toBeUndefined();
        const rest = (await v3('get', `/stacks/${movedStack}`).expect(200))
          .body;
        expect(body.data.repository.pullRequest).toEqual({
          stack: {
            id: rest.node_id,
            number: movedStack,
            baseRefName: 'main',
            size: 2,
            entries: {
              totalCount: 2,
              nodes: rest.pull_requests.map(
                (entry: { number: number }, index: number) => ({
                  position: index + 1,
                  pullRequest: { number: entry.number },
                }),
              ),
            },
          },
          stackEntry: { position: 1, stack: { number: movedStack } },
        });
      });

      it('answers null for an unstacked request', async () => {
        expect((await stackOf(busy)).data.repository.pullRequest).toEqual({
          stack: null,
          stackEntry: null,
        });
      });

      it('resolves a stack through node(id:)', async () => {
        const rest = (await v3('get', `/stacks/${movedStack}`).expect(200))
          .body;
        const { body } = await graphql(
          `{ node(id: "${rest.node_id}") { ... on PullRequestStack { number size } } }`,
          owner.key,
        ).expect(200);
        expect(body.data.node).toEqual({ number: movedStack, size: 2 });
      });
    });
  },
);
