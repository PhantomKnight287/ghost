import { expect, it } from 'vitest';

import { secretContext } from './data-key-owner.js';

it('tells owners, scopes and names apart', () => {
  // Stored secrets decrypt only with this exact text, so changing it means encrypting all of them again.
  expect(
    secretContext({ repositoryId: 'r1' }, { scope: 'actions', name: 'TOKEN' }),
  ).toBe('repository:r1:actions:TOKEN');
  expect(
    secretContext(
      { organizationId: 'o1' },
      { scope: 'actions', name: 'TOKEN' },
    ),
  ).toBe('organization:o1:actions:TOKEN');
});
