import path from 'node:path';

import type { CodeSearchFile } from './zoekt.js';

// More than anyone reads in a sidebar, and few enough to send with every page.
const MAX_FACETS = 20;

/** What matching files can be narrowed to: their languages, and the directories where they first part ways, so narrowing to one opens up the next level. Most files first. */
export function facetsOf(files: Pick<CodeSearchFile, 'path' | 'language'>[]) {
  const directories = files.map((file) =>
    path.posix.dirname(file.path).split('/'),
  );
  const [first = []] = directories;
  let shared = 0;
  while (
    first[shared] !== undefined &&
    directories.every((directory) => directory[shared] === first[shared])
  )
    shared++;

  return {
    languages: tally(files.map((file) => file.language)),
    paths: tally(
      directories.map((directory) =>
        // A file in the shared directory itself is in none of those below it.
        directory[0] === '.' || directory.length === shared
          ? ''
          : directory.slice(0, shared + 1).join('/'),
      ),
    ),
  };
}

/** How many files carry each name, most first. */
export function tally(names: string[]) {
  const counts = new Map<string, number>();
  for (const name of names)
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, MAX_FACETS);
}
