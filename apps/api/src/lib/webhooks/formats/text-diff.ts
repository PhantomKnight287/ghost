import { structuredPatch } from 'diff';

export type DiffLine = { kind: 'added' | 'removed' | 'same'; text: string };

// Enough to see what an edit did; the rest is a click away.
const LISTED_LINES = 12;
const LINE_LENGTH = 160;
// What stays in front of the first change in a long line, so it reads in its sentence.
const LEAD = 40;

const KINDS = { '+': 'added', '-': 'removed', ' ': 'same' } as const;

/** The lines an edit changed, with one line around each change, for a chat message. Empty when the texts read alike, or are too different to compare within a moment. */
export function textDiff(before: string, after: string) {
  const patch = structuredPatch(
    '',
    '',
    readable(before),
    readable(after),
    '',
    '',
    {
      context: 1,
      timeout: 100,
    },
  );
  const all = (patch?.hunks ?? []).flatMap((hunk) =>
    hunk.lines.flatMap((line): DiffLine[] => {
      const kind = KINDS[line[0] as keyof typeof KINDS];
      return kind ? [{ kind, text: line.slice(1) }] : [];
    }),
  );
  const lines: DiffLine[] = [];
  for (let start = 0; start < all.length; ) {
    const removed = runOf(all, start, 'removed');
    const added = runOf(all, start + removed, 'added');
    if (removed + added === 0) {
      lines.push(all[start++]!);
      continue;
    }
    const from = all.slice(start, start + removed);
    const to = all.slice(start + removed, start + removed + added);
    // Markdown keeps a paragraph on one line, so a changed line is cut to where it changed.
    for (let at = 0; at < Math.min(removed, added); at++) {
      const cut = sharedLead(from[at]!.text, to[at]!.text) - LEAD;
      if (cut <= 0) continue;
      from[at]!.text = `…${from[at]!.text.slice(cut)}`;
      to[at]!.text = `…${to[at]!.text.slice(cut)}`;
    }
    // a rewrite shows some of both sides rather than only what it removed
    const each = removed && added ? LISTED_LINES / 2 : LISTED_LINES;
    lines.push(...from.slice(0, each), ...to.slice(0, each));
    start += removed + added;
  }
  const listed = lines.slice(0, LISTED_LINES).map(({ kind, text }) => ({
    kind,
    text:
      text.length > LINE_LENGTH ? `${text.slice(0, LINE_LENGTH - 1)}…` : text,
  }));
  return { lines: listed, more: changedIn(all) - changedIn(listed) };
}

/** Without what a reader cannot see: line ending style and trailing space. Trimmed line by line, since a regex for it takes quadratic time on a long run of spaces. */
const readable = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trimEnd();

const changedIn = (lines: DiffLine[]) =>
  lines.filter(({ kind }) => kind !== 'same').length;

function runOf(lines: DiffLine[], start: number, kind: DiffLine['kind']) {
  let length = 0;
  while (lines[start + length]?.kind === kind) length++;
  return length;
}

function sharedLead(a: string, b: string) {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length++;
  return length;
}
