import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasBackends } from './harness.js';
import { stackFixtures } from './stack-fixtures.js';

type TimelineItem = {
  kind: string;
  event?: { type: string; details: Record<string, unknown> | null };
};

describe.skipIf(!hasBackends)(
  'stack details on timeline events',
  { timeout: 60_000 },
  () => {
    let fx: Awaited<ReturnType<typeof stackFixtures>>;

    const events = async (repo: string, number: number) => {
      const { body } = await fx
        .api()
        .get(
          `/api/repositories/${fx.owner.username}/${repo}/issues/${number}/timeline`,
        )
        .expect(200);
      return (body.timeline as TimelineItem[])
        .filter((item) => item.kind === 'event')
        .map((item) => item.event!);
    };

    beforeAll(async () => {
      fx = await stackFixtures('stacktimeline');
    }, 120_000);
    afterAll(async () => fx?.close());

    it('names the stack on a stack event, and both branches on a base change', async () => {
      const repo = await fx.chain();
      await fx
        .api()
        .patch(fx.pulls(repo, '/2'))
        .set('cookie', fx.owner.cookie)
        .send({ base: 'main' })
        .expect(200);
      const changed = (await events(repo, 2)).find(
        ({ type }) => type === 'base_ref_changed',
      );
      expect(changed?.details).toMatchObject({ from: 'a', to: 'main' });

      const stacked = await fx.stacked();
      const added = (await events(stacked, 2)).find(
        ({ type }) => type === 'added_to_stack',
      );
      expect(added?.details).toMatchObject({ stackNumber: 4 });
    });

    it('names the branch a merge landed on', async () => {
      const repo = await fx.chain();
      await fx
        .api()
        .post(fx.pulls(repo, '/1/merge'))
        .set('cookie', fx.owner.cookie)
        .send({ method: 'merge' })
        .expect(201);
      const merged = (await events(repo, 1)).find(
        ({ type }) => type === 'merged',
      );
      expect(merged?.details).toMatchObject({ ref: 'main' });
    });
  },
);
