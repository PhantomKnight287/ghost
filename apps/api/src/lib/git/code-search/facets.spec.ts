import { describe, expect, it } from 'vitest';

import { facetsOf } from './facets.js';

const files = (...paths: string[]) =>
  paths.map((path) => ({
    path,
    language: path.endsWith('.ts') ? 'TypeScript' : '',
  }));

describe('facetsOf', () => {
  it('counts languages, leaving out files without one', () => {
    expect(facetsOf(files('a.ts', 'b.ts', 'LICENSE')).languages).toEqual([
      { name: 'TypeScript', count: 2 },
    ]);
  });

  it('lists the directories at the top, most files first', () => {
    expect(
      facetsOf(files('docs/a.md', 'apps/web/b.ts', 'apps/api/c.ts', 'd.ts'))
        .paths,
    ).toEqual([
      { name: 'apps', count: 2 },
      { name: 'docs', count: 1 },
    ]);
  });

  it('opens the level below a directory every file is in', () => {
    expect(
      facetsOf(files('apps/web/a.ts', 'apps/api/src/b.ts', 'apps/c.ts')).paths,
    ).toEqual([
      { name: 'apps/api', count: 1 },
      { name: 'apps/web', count: 1 },
    ]);
  });

  it('has no directory to offer when the files share one, or there are none', () => {
    expect(facetsOf(files('apps/a.ts', 'apps/b.ts')).paths).toEqual([]);
    expect(facetsOf(files('a.ts')).paths).toEqual([]);
    expect(facetsOf([])).toEqual({ languages: [], paths: [] });
  });

  it('caps each list', () => {
    const many = files(...Array.from({ length: 30 }, (_, i) => `d${i}/a.ts`));
    expect(facetsOf(many).paths).toHaveLength(20);
  });
});
