import { describe, expect, it } from 'vitest';
import { assertChain, type ChainLink } from './stacks.js';
import { InvalidStackError } from './stacks.errors.js';

function link(number: number, overrides: Partial<ChainLink> = {}): ChainLink {
  return {
    number,
    state: 'open',
    baseRef: 'main',
    headRef: `branch-${number}`,
    sameRepository: true,
    stacked: false,
    ...overrides,
  };
}

function chain(): ChainLink[] {
  return [
    link(2, { baseRef: 'main', headRef: 'a' }),
    link(3, { baseRef: 'a', headRef: 'b' }),
  ];
}

function failure(
  links: ChainLink[],
  stack?: { baseRef: string; topHeadRef: string },
) {
  try {
    assertChain(links, stack);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidStackError);
    expect((error as InvalidStackError).status).toBe(422);
    return (error as InvalidStackError).message;
  }
  throw new Error('assertChain did not throw');
}

describe('assertChain', () => {
  it('accepts a chain of two', () => {
    expect(() => assertChain(chain())).not.toThrow();
  });

  it('accepts a chain of three', () => {
    const links = [...chain(), link(4, { baseRef: 'b', headRef: 'c' })];
    expect(() => assertChain(links)).not.toThrow();
  });

  it('accepts a single link that extends a stack', () => {
    expect(() =>
      assertChain([link(5, { baseRef: 'top' })], {
        baseRef: 'main',
        topHeadRef: 'top',
      }),
    ).not.toThrow();
  });

  it('needs two pull requests without a stack below', () => {
    expect(failure([link(2)])).toBe('A stack needs at least two pull requests');
  });

  it('rejects a duplicate number', () => {
    const links = [link(2, { headRef: 'a' }), link(2, { baseRef: 'a' })];
    expect(failure(links)).toBe('Pull request #2 appears twice');
  });

  it('rejects a request that is not open', () => {
    const links = chain();
    links[0] = link(2, { headRef: 'a', state: 'merged' });
    expect(failure(links)).toBe('Pull request #2 is not open');
  });

  it('rejects a request from a fork', () => {
    const links = chain();
    links[0] = link(2, { headRef: 'a', sameRepository: false });
    expect(failure(links)).toBe(
      'Pull request #2 comes from a fork; stacks must be in one repository',
    );
  });

  it('rejects a request already in a stack', () => {
    const links = chain();
    links[0] = link(2, { headRef: 'a', stacked: true });
    expect(failure(links)).toBe('Pull request #2 is already in a stack');
  });

  it('rejects a link not based on the head below it', () => {
    const links = [chain()[0]!, link(3, { baseRef: 'other' })];
    expect(failure(links)).toBe(
      'Pull request #3 must be based on a, the head of #2',
    );
  });

  it('rejects a first link not based on the top of the stack below', () => {
    expect(
      failure([link(5, { baseRef: 'main' })], {
        baseRef: 'main',
        topHeadRef: 'top',
      }),
    ).toBe(
      'Pull request #5 must be based on top, the head of the top of the stack',
    );
  });

  it('rejects a request from the stack base', () => {
    const links = [
      link(2, { baseRef: 'main', headRef: 'a' }),
      link(3, { baseRef: 'a', headRef: 'main' }),
    ];
    expect(failure(links)).toBe(
      'Pull request #3 comes from main, the base of the stack',
    );
  });

  it('rejects a request from the base of the stack it extends', () => {
    expect(
      failure([link(5, { baseRef: 'top', headRef: 'main' })], {
        baseRef: 'main',
        topHeadRef: 'top',
      }),
    ).toBe('Pull request #5 comes from main, the base of the stack');
  });
});
