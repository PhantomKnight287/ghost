import { describe, expect, it } from 'vitest';

import { textDiff } from './text-diff.js';

const shown = (before: string, after: string) =>
  textDiff(before, after).lines.map(({ kind, text }) => [kind, text]);

const numbered = (word: string, count: number) =>
  Array.from({ length: count }, (_, line) => `${word} ${line}`).join('\n');

describe('textDiff', () => {
  it('shows the changed lines with one line around them', () => {
    expect(shown('a\nb\nc\nd\ne', 'a\nb\nC\nd\ne')).toEqual([
      ['same', 'b'],
      ['removed', 'c'],
      ['added', 'C'],
      ['same', 'd'],
    ]);
  });

  it('reads a text written or cleared as all added or all removed', () => {
    expect(shown('', 'new')).toEqual([['added', 'new']]);
    expect(shown('old', '')).toEqual([['removed', 'old']]);
    expect(textDiff('same', 'same')).toEqual({ lines: [], more: 0 });
  });

  it('cuts a long line to where it changed', () => {
    const lead = 'word '.repeat(60);
    const [removed, added] = textDiff(`${lead}old end`, `${lead}new end`).lines;
    expect(removed?.text).toMatch(/^….{40}old end$/);
    expect(added?.text).toMatch(/^….{40}new end$/);
  });

  it('counts what it leaves out', () => {
    const { lines, more } = textDiff('', numbered('line', 20));
    expect(lines).toHaveLength(12);
    expect(more).toBe(8);
  });

  it('shows both sides of a rewrite', () => {
    const { lines, more } = textDiff(numbered('old', 20), numbered('new', 20));
    expect(lines.map(({ kind }) => kind)).toEqual([
      ...Array(6).fill('removed'),
      ...Array(6).fill('added'),
    ]);
    expect(more).toBe(28);
  });

  it('stays quick on a long run of spaces', () => {
    const spaced = `a${' '.repeat(100_000)}b`;
    const started = performance.now();
    textDiff(spaced, `${spaced}c`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('ignores what a reader cannot see', () => {
    expect(textDiff('a\r\nb  ', 'a\nb\n').lines).toEqual([]);
  });
});
