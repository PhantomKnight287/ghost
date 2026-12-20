import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { StacksService } from '../src/resources/pull-requests/stacks.service.js';
import { stackFixtures } from './stack-fixtures.js';
import { hasBackends } from './harness.js';

describe.skipIf(!hasBackends)(
  'stack on pull requests',
  { timeout: 60_000 },
  () => {
    let fx: Awaited<ReturnType<typeof stackFixtures>>;

    beforeAll(async () => {
      fx = await stackFixtures('stackfields');
    }, 120_000);
    afterAll(async () => fx?.close());

    // A stack takes the next issue number, so it is #4 after three requests.
    it("carries a request's stack on the request", async () => {
      const repo = await fx.stacked();
      const { body } = await fx.api().get(fx.pulls(repo, '/2')).expect(200);
      expect(body.stack).toEqual({ number: 4, size: 3, position: 2 });
    });

    it('carries it on the list, and null on a request in no stack, with one stack query for the page', async () => {
      const repo = await fx.stacked(2);
      const spy = vi.spyOn(fx.app.get(StacksService), 'stackOf');
      const { body } = await fx.api().get(fx.pulls(repo)).expect(200);
      const byNumber = new Map(
        body.pullRequests.map((p: { number: number; stack: unknown }) => [
          p.number,
          p.stack,
        ]),
      );
      expect(byNumber.get(1)).toEqual({ number: 4, size: 2, position: 1 });
      expect(byNumber.get(2)).toEqual({ number: 4, size: 2, position: 2 });
      expect(byNumber.get(3)).toBeNull();
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
    });
  },
);
