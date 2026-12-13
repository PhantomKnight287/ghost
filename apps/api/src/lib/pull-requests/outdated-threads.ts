import { diffBlobs, mergeBase } from '../git/diff/diff.js';

export interface ThreadAnchor {
  id: string;
  path: string;
  commitSha: string;
  /** The merge base the thread's diff was taken from; null on threads older than the record of it. */
  baseSha: string | null;
}

const rangeKey = (thread: ThreadAnchor) =>
  `${thread.baseSha ?? ''}..${thread.commitSha}`;

/** Ids of the threads whose file no longer has the diff it had when each was left, so their line numbers no longer point at what was commented. A thread on a file neither side has touched since stays current. A commit that cannot be read any more outdates its threads, and so does a request with no diff left. */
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
  const earlier = threads.filter(
    (thread) => thread.commitSha !== headSha || thread.baseSha !== currentBase,
  );
  if (!currentBase)
    return new Set(
      earlier
        .filter((thread) => thread.commitSha !== headSha)
        .map((thread) => thread.id),
    );

  const now = await diffBlobs({
    gitDir,
    alternates,
    from: currentBase,
    to: headSha,
  });
  // A thread from before its base was recorded is measured from where its commit meets the base today.
  const ranges = new Map<string, { from: string | null; to: string }>();
  for (const thread of earlier) {
    const key = rangeKey(thread);
    if (!ranges.has(key))
      ranges.set(key, {
        from:
          thread.baseSha ??
          (await mergeBase({
            gitDir,
            alternates,
            a: baseSha,
            b: thread.commitSha,
          })),
        to: thread.commitSha,
      });
  }
  const then = new Map(
    await Promise.all(
      [...ranges].map(
        async ([key, { from, to }]) =>
          [
            key,
            from
              ? await diffBlobs({ gitDir, alternates, from, to }).catch(
                  () => null,
                )
              : null,
          ] as const,
      ),
    ),
  );

  return new Set(
    earlier
      .filter((thread) => {
        const was = then.get(rangeKey(thread))?.get(thread.path);
        return was === undefined || was !== now.get(thread.path);
      })
      .map((thread) => thread.id),
  );
}
