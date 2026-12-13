import { diffBlobs, mergeBase } from '../git/diff/diff.js';

export interface ThreadAnchor {
  id: string;
  path: string;
  commitSha: string;
}

/** Ids of the threads whose file no longer has the diff it had at the commit each was left on, so their line numbers no longer point at what was commented. A thread on a file the head has not touched since stays current. A commit that cannot be read any more outdates its threads. */
export async function outdatedThreads({
  gitDir,
  alternates,
  baseSha,
  mergeBase: currentBase,
  headSha,
  threads,
}: {
  gitDir: string;
  alternates?: string[];
  baseSha: string;
  mergeBase: string | null;
  headSha: string;
  threads: ThreadAnchor[];
}): Promise<Set<string>> {
  const earlier = threads.filter((thread) => thread.commitSha !== headSha);
  if (earlier.length === 0) return new Set();

  const now = currentBase
    ? await diffBlobs({ gitDir, alternates, from: currentBase, to: headSha })
    : new Map<string, string>();
  const then = new Map(
    await Promise.all(
      [...new Set(earlier.map((thread) => thread.commitSha))].map(
        async (commitSha) => {
          const base = await mergeBase({
            gitDir,
            alternates,
            a: baseSha,
            b: commitSha,
          });
          const blobs = base
            ? await diffBlobs({
                gitDir,
                alternates,
                from: base,
                to: commitSha,
              }).catch(() => null)
            : null;
          return [commitSha, blobs] as const;
        },
      ),
    ),
  );

  return new Set(
    earlier
      .filter((thread) => {
        const was = then.get(thread.commitSha)?.get(thread.path);
        return was === undefined || was !== now.get(thread.path);
      })
      .map((thread) => thread.id),
  );
}
