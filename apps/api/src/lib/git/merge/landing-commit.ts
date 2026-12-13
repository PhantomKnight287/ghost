import { containsCommit } from '../diff/diff.js';
import { runGit } from '../exec/run-git.js';

/** The commit on `tip`'s first-parent line through which `head` landed: the merge commit of a merge, or `head` itself after a fast-forward. Null when `tip` does not contain `head`, or `since` already did, so the landing is not this range's. Once a first-parent commit contains `head` every later one does too, so the line is searched by halves. Throws when git cannot answer, `head` unreadable among the causes, rather than settle on a later commit. */
export async function landingCommit({
  gitDir,
  head,
  tip,
  since,
}: {
  gitDir: string;
  head: string;
  tip: string;
  since?: string | null;
}): Promise<string | null> {
  if (!(await containsCommit(gitDir, head, tip))) return null;
  if (since && (await containsCommit(gitDir, head, since))) return null;

  const line = (
    await runGit({
      args: [
        'rev-list',
        '--first-parent',
        '--reverse',
        '--end-of-options',
        tip,
        ...(since ? [`^${since}`] : []),
      ],
      gitDir,
    })
  )
    .split('\n')
    .filter(Boolean);

  let [low, high] = [0, line.length - 1];
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (await containsCommit(gitDir, head, line[middle])) high = middle;
    else low = middle + 1;
  }
  return line[low] ?? null;
}
