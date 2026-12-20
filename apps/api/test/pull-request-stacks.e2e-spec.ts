import { type Database } from '@ghost/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DATABASE } from '../src/database/database.module.js';
import { hasBackends, signUp } from './harness.js';
import { stackFixtures } from './stack-fixtures.js';

describe.skipIf(!hasBackends)(
  'Ghost-native stack routes',
  { timeout: 60_000 },
  () => {
    let fx: Awaited<ReturnType<typeof stackFixtures>>;
    let stranger: Awaited<ReturnType<typeof signUp>>;

    const as = (cookie: string) => ({ cookie });
    const create = (repo: string, numbers: number[]) =>
      fx
        .api()
        .post(fx.stacksPath(repo))
        .set(as(fx.owner.cookie))
        .send({ numbers });

    beforeAll(async () => {
      fx = await stackFixtures('stackroutes');
      stranger = await signUp(fx.app, `stackstranger${Date.now()}`);
    }, 120_000);
    afterAll(async () => fx?.close());

    it('creates, adds to, reads and unstacks a stack', async () => {
      const repo = await fx.chain();

      const created = await create(repo, [1, 2]).expect(201);
      // A stack takes the next issue number, so it is #4 after three requests.
      const number = created.body.number as number;
      expect(number).toBe(4);
      expect(created.body).toMatchObject({ baseRef: 'main', open: true });
      expect(
        created.body.entries.map((e: { number: number }) => e.number),
      ).toEqual([1, 2]);
      expect(created.body.entries[1]).toMatchObject({
        title: 'Land b',
        state: 'open',
        merged: false,
        draft: false,
        baseRef: 'a',
        headRef: 'b',
        position: 2,
        authorUsername: fx.owner.username,
      });

      const added = await fx
        .api()
        .post(fx.stacksPath(repo, `/${number}/add`))
        .set(as(fx.owner.cookie))
        .send({ numbers: [3] })
        .expect(200);
      expect(added.body.entries).toHaveLength(3);
      const read = await fx
        .api()
        .get(fx.stacksPath(repo, `/${number}`))
        .expect(200);
      expect(read.body).toEqual(added.body);

      await fx
        .api()
        .post(fx.stacksPath(repo, `/${number}/unstack`))
        .set(as(fx.owner.cookie))
        .expect(204);
      await fx
        .api()
        .get(fx.stacksPath(repo, `/${number}`))
        .expect(404);
    });

    it('refuses a request that is already in a stack, and a missing stack', async () => {
      const repo = await fx.chain();
      await create(repo, [1, 2]).expect(201);
      const again = await create(repo, [1, 2]).expect(422);
      expect(again.body.message).toBe('Pull request #1 is already in a stack');
      await fx.api().get(fx.stacksPath(repo, '/99')).expect(404);
    });

    it('answers 409 while another writer holds the stack', async () => {
      const repo = await fx.chain();
      const { body } = await create(repo, [1, 2]).expect(201);
      const db = fx.app.get<Database>(DATABASE);
      let answered: number | undefined;
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`select id from pull_request_stack where number = ${body.number} for update`,
        );
        answered = (
          await fx
            .api()
            .post(fx.stacksPath(repo, `/${body.number}/add`))
            .set(as(fx.owner.cookie))
            .send({ numbers: [3] })
        ).status;
      });
      expect(answered).toBe(409);
    });

    it('unstacks what is not merged and answers the stack, then refuses when nothing is left to remove', async () => {
      const repo = await fx.chain();
      const { body } = await create(repo, [1, 2]).expect(201);
      await fx
        .api()
        .post(fx.pulls(repo, '/1/merge'))
        .set(as(fx.owner.cookie))
        .send({ method: 'merge' })
        .expect(201);
      const left = await fx
        .api()
        .post(fx.stacksPath(repo, `/${body.number}/unstack`))
        .set(as(fx.owner.cookie))
        .expect(200);
      expect(
        left.body.entries.map((e: { number: number }) => e.number),
      ).toEqual([1]);
      await fx
        .api()
        .post(fx.stacksPath(repo, `/${body.number}/unstack`))
        .set(as(fx.owner.cookie))
        .expect(422);
    });

    it('lets a reader read a public stack and refuses a reader every write', async () => {
      const repo = await fx.chain();
      const { body } = await create(repo, [1, 2]).expect(201);
      await fx
        .api()
        .get(fx.stacksPath(repo, `/${body.number}`))
        .set(as(stranger.cookie))
        .expect(200);
      for (const attempt of [
        fx
          .api()
          .post(fx.stacksPath(repo))
          .send({ numbers: [3] }),
        fx
          .api()
          .post(fx.stacksPath(repo, `/${body.number}/add`))
          .send({ numbers: [3] }),
        fx.api().post(fx.stacksPath(repo, `/${body.number}/unstack`)),
      ]) {
        const { status } = await attempt.set(as(stranger.cookie));
        expect([403, 404]).toContain(status);
      }
    });
  },
);
