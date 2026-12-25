import { type Hunk, hunksByPath } from '../git/diff/diff.js';

type DiffSide = 'deletions' | 'additions';

export interface ThreadPosition {
  id: string;
  path: string;
  side: DiffSide;
  line: number;
  /** The commit the `additions` side was read at. */
  commitSha: string;
  /** The commit the `deletions` side was read at; null on threads older than the record of it. */
  baseSha: string | null;
}

/** Where `line` of the old side went on the new side, or null once it was changed or removed. */
export function movedLine(hunks: Hunk[], line: number) {
  let shift = 0;
  for (const hunk of hunks) {
    if (line < hunk.deletions[0]) break;
    if (line > hunk.deletions[1]) {
      shift = hunk.additions[1] - hunk.deletions[1];
      continue;
    }
    const row = hunk.lines.find(
      ({ kind, old }) => kind !== '+' && old === line,
    );
    return row?.kind === ' ' ? row.new : null;
  }
  return line + shift;
}

/** The line each thread sits on in the diff `from..to`, keyed by thread id. A thread is left out when its line was changed since, or when that diff does not show it. */
export async function threadLines({
  gitDir,
  alternates,
  from,
  to,
  threads,
}: {
  gitDir: string;
  alternates?: string[];
  from: string;
  to: string;
  threads: ThreadPosition[];
}): Promise<Map<string, number>> {
  const lines = new Map<string, number>();
  if (threads.length === 0) return lines;

  // One diff per commit threads were left on, and one for what is shown, however many threads there are.
  const groups = new Map<
    string,
    { origin: string; target: string; threads: ThreadPosition[] }
  >();
  for (const thread of threads) {
    const [origin, target] =
      thread.side === 'additions'
        ? [thread.commitSha, to]
        : [thread.baseSha, from];
    if (!origin) continue;
    const key = `${origin}..${target}`;
    const group = groups.get(key) ?? { origin, target, threads: [] };
    group.threads.push(thread);
    groups.set(key, group);
  }

  const read = (range: { from: string; to: string }, of: ThreadPosition[]) =>
    hunksByPath({
      gitDir,
      alternates,
      ...range,
      paths: [...new Set(of.map(({ path }) => path))],
    });
  const [shown, ...moves] = await Promise.all([
    read({ from, to }, threads),
    ...[...groups.values()].map(({ origin, target, threads: of }) =>
      origin === target
        ? new Map<string, Hunk[]>()
        : // A commit dropped by a force-push may be gone, and its threads with it.
          read({ from: origin, to: target }, of).catch(() => null),
    ),
  ]);

  for (const [index, group] of [...groups.values()].entries()) {
    const moved = moves[index];
    if (!moved) continue;
    for (const { id, path, side, line } of group.threads) {
      const now = movedLine(moved.get(path) ?? [], line);
      const isShown =
        now !== null &&
        shown
          .get(path)
          ?.some((hunk) => now >= hunk[side][0] && now <= hunk[side][1]);
      if (isShown) lines.set(id, now);
    }
  }
  return lines;
}
