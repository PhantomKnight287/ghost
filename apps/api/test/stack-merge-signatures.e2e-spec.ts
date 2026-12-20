import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';

import { hasBackends } from './harness.js';
import { stackFixtures } from './stack-fixtures.js';

describe.skipIf(!hasBackends)(
  'a stack group judged under each merge method',
  { timeout: 90_000 },
  () => {
    let fx: Awaited<ReturnType<typeof stackFixtures>>;

    const rule = (repo: string, name: string, rules: object[]) =>
      fx
        .api()
        .post(`/api/repositories/${fx.owner.username}/${repo}/rulesets`)
        .set('cookie', fx.owner.cookie)
        .send({
          name,
          target: 'branch',
          enforcement: 'active',
          include: ['main'],
          exclude: [],
          bypassActors: [],
          rules,
        })
        .expect(201);
    const requirements = async (repo: string, method?: string) =>
      (
        await fx
          .api()
          .get(
            fx.pulls(
              repo,
              `/3/merge-requirements${method ? `?method=${method}` : ''}`,
            ),
          )
          .set('cookie', fx.owner.cookie)
          .expect(200)
      ).body;

    beforeAll(async () => {
      const platform = await openpgp.generateKey({
        userIDs: [{ name: 'Ghost', email: 'noreply@ghost.local' }],
        format: 'object',
      });
      fx = await stackFixtures('stacksigs', {
        COMMIT_SIGNING_KEY: Buffer.from(platform.privateKey.armor()).toString(
          'base64',
        ),
      });
    }, 120_000);
    afterAll(async () => fx?.close());

    it('does not let one method refuse the group while another would merge it', async () => {
      const repo = await fx.stacked();
      await rule(repo, 'signed commits', [{ type: 'required_signatures' }]);
      // A merge commit would carry the unsigned source commits; a squash is one commit the server signs.
      const merging = await requirements(repo, 'merge');
      expect(merging.stack.groupViolations.length).toBeGreaterThan(0);
      expect(
        merging.stack.groupViolations.every(
          ({ requirement }: { requirement: string }) =>
            requirement === 'signatures',
        ),
      ).toBe(true);
      expect(
        (await requirements(repo, 'squash')).stack.groupViolations,
      ).toEqual([]);
      // Asked for no method, the group is blocked only by what every allowed method refuses.
      expect((await requirements(repo)).stack.groupViolations).toEqual([]);
    });

    it('still blocks the group when every allowed method is refused', async () => {
      const repo = await fx.stacked();
      await rule(repo, 'signed commits and approval', [
        { type: 'required_signatures' },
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
      ]);
      const { stack } = await requirements(repo);
      expect(stack.groupViolations).toHaveLength(1);
      expect(stack.groupViolations[0].requirement).toBe('approvals');
    });
  },
);
