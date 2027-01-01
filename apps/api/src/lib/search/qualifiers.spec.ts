import { describe, expect, it } from 'vitest';

import { repositoryQualifiers } from './qualifiers.js';

describe('repositoryQualifiers', () => {
  it('takes the owner out of the query', () => {
    expect(repositoryQualifiers('org:acme parser')).toEqual({
      owner: 'acme',
      name: null,
      rest: 'parser',
    });
    expect(repositoryQualifiers('parser user:alice  lexer')).toEqual({
      owner: 'alice',
      name: null,
      rest: 'parser lexer',
    });
  });

  it('leaves a query without one alone', () => {
    expect(repositoryQualifiers('  parser  ')).toEqual({
      owner: null,
      name: null,
      rest: 'parser',
    });
  });

  it('lets the last qualifier win', () => {
    expect(repositoryQualifiers('org:acme org:ghost')).toEqual({
      owner: 'ghost',
      name: null,
      rest: '',
    });
  });

  it('takes a repository out with its owner', () => {
    expect(repositoryQualifiers('repo:acme/tools cursor')).toEqual({
      owner: 'acme',
      name: 'tools',
      rest: 'cursor',
    });
    expect(repositoryQualifiers('(a or b) repo:acme/tools').rest).toBe(
      '(a or b)',
    );
  });

  it('forgets the repository when an owner follows it', () => {
    expect(repositoryQualifiers('repo:acme/tools org:ghost')).toEqual({
      owner: 'ghost',
      name: null,
      rest: '',
    });
  });

  it('leaves a quoted phrase whole', () => {
    expect(
      repositoryQualifiers('"see  repo:acme/tools here" org:ghost'),
    ).toEqual({
      owner: 'ghost',
      name: null,
      rest: '"see  repo:acme/tools here"',
    });
    expect(repositoryQualifiers('"open repo:acme/tools').rest).toBe('"open');
  });

  it('leaves what names no repository in the text', () => {
    expect(repositoryQualifiers('repo:tools -repo:a/b').rest).toBe(
      'repo:tools -repo:a/b',
    );
  });
});
