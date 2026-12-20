import { type Database, schema } from '@ghost/db';
import { count } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { MergeBuilderService } from '../src/services/pull-requests/merge-builder.service.js';
import { hasBackends, signUp } from './harness.js';
import { stackFixtures } from './stack-fixtures.js';

describe.skipIf(!hasBackends)(
  'merge requirements of a stacked request',
  { timeout: 90_000 },
  () => {
    let fx: Awaited<ReturnType<typeof stackFixtures>>;

    const requirements = async (repo: string, number: number) =>
      (
        await fx
          .api()
          .get(fx.pulls(repo, `/${number}/merge-requirements`))
          .set('cookie', fx.owner.cookie)
          .expect(200)
      ).body;
    const approvalRule = (repo: string) =>
      fx
        .api()
        .post(`/api/repositories/${fx.owner.username}/${repo}/rulesets`)
        .set('cookie', fx.owner.cookie)
        .send({
          name: 'one approval',
          target: 'branch',
          enforcement: 'active',
          include: ['main'],
          exclude: [],
          bypassActors: [],
          rules: [
            {
              type: 'pull_request',
              parameters: {
                required_approving_review_count: 1,
                dismiss_stale_reviews_on_push: false,
                require_code_owner_review: false,
                require_last_push_approval: false,
                required_review_thread_resolution: false,
                allowed_merge_methods: ['merge', 'squash', 'rebase'],
              },
            },
          ],
        })
        .expect(201);

    beforeAll(async () => {
      fx = await stackFixtures('stackreqs');
    }, 120_000);
    afterAll(async () => fx?.close());

    it('names the whole group, bottom first, with the target last and no blockers', async () => {
      const repo = await fx.stacked();
      const { stack } = await requirements(repo, 3);
      expect(stack).toMatchObject({
        includes: [
          { number: 1, target: false, blockers: [] },
          { number: 2, target: false, blockers: [] },
          { number: 3, target: true, blockers: [] },
        ],
        groupViolations: [],
        groupBypassed: [],
      });
    });

    it('describes the stack for the bottom request too, naming what stays above it', async () => {
      const repo = await fx.stacked();
      const { stack } = await requirements(repo, 1);
      expect(stack).toMatchObject({
        baseRef: 'main',
        includes: [{ number: 1, target: true, blockers: [] }],
        above: [
          { number: 2, title: 'Land b' },
          { number: 3, title: 'Land c' },
        ],
        groupViolations: [],
      });
    });

    it('lists nothing above the top request', async () => {
      const repo = await fx.stacked();
      const { stack } = await requirements(repo, 3);
      expect(stack.above).toEqual([]);
      expect(stack.baseRef).toBe('main');
    });

    it('is null for a request in no stack, and keeps the existing fields', async () => {
      const repo = await fx.chain();
      const body = await requirements(repo, 2);
      expect(body.stack).toBeNull();
      expect(body).toMatchObject({
        violations: [],
        allowedMethods: expect.any(Array),
      });
    });

    it('leaves out an entry already merged', async () => {
      const repo = await fx.stacked();
      await fx
        .api()
        .post(fx.pulls(repo, '/1/merge'))
        .set('cookie', fx.owner.cookie)
        .send({ method: 'merge' })
        .expect(201);
      const { stack } = await requirements(repo, 3);
      expect(stack.includes.map((e: { number: number }) => e.number)).toEqual([
        2, 3,
      ]);
    });

    it('reports a draft, a closed and an unrebased entry as blockers, without judging the group', async () => {
      const repo = await fx.repository();
      await fx.open(repo, 'a', 'main', true);
      await fx.open(repo, 'b', 'a');
      await fx.open(repo, 'c', 'b');
      await fx.stack(repo, [1, 2, 3]);
      await approvalRule(repo);
      let { stack } = await requirements(repo, 3);
      expect(stack.includes[0]).toMatchObject({
        number: 1,
        blockers: ['draft'],
      });
      expect(stack.groupViolations).toEqual([]);

      await fx
        .api()
        .post(fx.pulls(repo, '/1/ready'))
        .set('cookie', fx.owner.cookie)
        .expect(201);
      await fx
        .api()
        .patch(fx.pulls(repo, '/2/close'))
        .set('cookie', fx.owner.cookie)
        .expect(200);
      ({ stack } = await requirements(repo, 3));
      expect(stack.includes[1]).toMatchObject({
        number: 2,
        blockers: ['closed'],
      });
    });

    it('reports an entry that is not rebased onto the one below it', async () => {
      const repo = await fx.stacked();
      const old = fx.git('rev-parse', 'b');
      try {
        fx.commitOn('b', 'b', { 'two.txt': 'two, moved\n' });
        await fx.push(repo, 'b');
        const { stack } = await requirements(repo, 3);
        expect(stack.includes[2]).toMatchObject({
          number: 3,
          target: true,
          blockers: ['not_rebased'],
        });
      } finally {
        fx.git('checkout', '-q', '-B', 'b', old);
      }
    });

    it('judges the group once: one violation, and nothing changes', async () => {
      const repo = await fx.stacked();
      await approvalRule(repo);
      const db = fx.app.get<Database>(DATABASE);
      const [{ suites }] = await db
        .select({ suites: count() })
        .from(schema.ruleSuite);
      const tip = await fx.mainTip(repo);

      const { stack } = await requirements(repo, 3);

      expect(stack.groupViolations).toHaveLength(1);
      expect(stack.groupViolations[0]).toHaveProperty('message');
      expect(await fx.mainTip(repo)).toBe(tip);
      const states = await Promise.all(
        [1, 2, 3].map(
          async (n) =>
            (
              await fx
                .api()
                .get(fx.pulls(repo, `/${n}`))
                .expect(200)
            ).body.state,
        ),
      );
      expect(states).toEqual(['open', 'open', 'open']);
      const [{ after }] = await db
        .select({ after: count() })
        .from(schema.ruleSuite);
      expect(after).toBe(suites);
    });

    it('still refuses a request that is not open', async () => {
      const repo = await fx.stacked();
      await fx
        .api()
        .patch(fx.pulls(repo, '/3/close'))
        .set('cookie', fx.owner.cookie)
        .expect(200);
      await fx
        .api()
        .get(fx.pulls(repo, '/3/merge-requirements'))
        .set('cookie', fx.owner.cookie)
        .expect((res) => expect(res.status).toBeGreaterThanOrEqual(400));
    });

    it('does not hold a linear-history repository against a merge that its own method would satisfy', async () => {
      const repo = await fx.stacked();
      await fx
        .api()
        .post(`/api/repositories/${fx.owner.username}/${repo}/rulesets`)
        .set('cookie', fx.owner.cookie)
        .send({
          name: 'linear',
          target: 'branch',
          enforcement: 'active',
          include: ['main'],
          exclude: [],
          bypassActors: [],
          rules: [{ type: 'required_linear_history' }],
        })
        .expect(201);
      const { stack, allowedMethods } = await requirements(repo, 3);
      expect(allowedMethods).not.toContain('merge');
      expect(stack.groupViolations).toEqual([]);
      expect(stack.groupBypassed).toEqual([]);
    });

    it('builds nothing for a reader, who still sees the group and its blockers', async () => {
      const repo = await fx.stacked();
      await approvalRule(repo);
      const reader = await signUp(fx.app, `stackreader${Date.now()}`);
      const build = vi.spyOn(fx.app.get(MergeBuilderService), 'build');
      try {
        const { body } = await fx
          .api()
          .get(fx.pulls(repo, '/3/merge-requirements'))
          .set('cookie', reader.cookie)
          .expect(200);
        expect(body.stack.includes).toHaveLength(3);
        expect(body.stack.groupViolations).toEqual([]);
        expect(build).not.toHaveBeenCalled();
        // The writer's answer, for contrast, judges the group.
        expect(
          (await requirements(repo, 3)).stack.groupViolations,
        ).toHaveLength(1);
        expect(build).toHaveBeenCalled();
      } finally {
        build.mockRestore();
      }
    });
  },
);
