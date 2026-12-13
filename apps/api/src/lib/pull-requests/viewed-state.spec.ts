import { describe, expect, it } from 'vitest';

import { viewedState } from './viewed-state.js';

describe('viewedState', () => {
  it('is UNVIEWED without a mark', () => {
    expect(viewedState(undefined, 'a..b')).toBe('UNVIEWED');
  });

  it('is VIEWED when the mark names the current blobs', () => {
    expect(viewedState('a..b', 'a..b')).toBe('VIEWED');
  });

  it('is DISMISSED when the file changed since the mark', () => {
    expect(viewedState('a..b', 'a..c')).toBe('DISMISSED');
  });
});
