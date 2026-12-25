import path from 'node:path';
import type { Readable } from 'node:stream';

import { GitCommandFailedError } from '../exec/exec.errors.js';
import { runGit, runGitReadable } from '../exec/run-git.js';

const GITLINK_MODE = '160000';

export interface ChangedPath {
  /** `A` added, `M` modified, `D` deleted, `T` changed type. */
  status: string;
  path: string;
  /** The commit a submodule is pinned to on each side, null on a side where the path is no submodule. Null when neither side is one. */
  submodule: { from: string | null; to: string | null } | null;
}

interface RawRecord {
  srcMode: string;
  dstMode: string;
  srcOid: string;
  dstOid: string;
  status: string;
  path: string;
}

function rawRecords(raw: string) {
  const fields = raw.split('\0');
  const records: RawRecord[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [srcMode, dstMode, srcOid, dstOid, status] = fields[i]
      .slice(1)
      .split(' ');
    records.push({
      srcMode,
      dstMode,
      srcOid,
      dstOid,
      status,
      path: fields[i + 1],
    });
  }
  return records;
}

/** Parses `--raw -z --no-renames --no-abbrev`: ":<srcmode> <dstmode> <srcoid> <dstoid> <status>" then the path, one field each. */
export function parseRawChanges(raw: string): ChangedPath[] {
  return rawRecords(raw).map(
    ({ srcMode, dstMode, srcOid, dstOid, status, path }) => {
      const from = srcMode === GITLINK_MODE ? srcOid : null;
      const to = dstMode === GITLINK_MODE ? dstOid : null;
      return { status, path, submodule: from || to ? { from, to } : null };
    },
  );
}

/** Each changed path's `<base mode>:<base blob>..<head mode>:<head blob>`: equal for two ranges exactly when the path's diff is the same in both, a mode change included. */
export async function diffBlobs({ gitDir, alternates, from, to }: DiffRange) {
  const raw = await runGit({
    args: [
      'diff',
      '--raw',
      '--no-abbrev',
      '--no-renames',
      '-z',
      '--end-of-options',
      from,
      to,
    ],
    gitDir,
    env: alternatesEnv(alternates),
  });
  return new Map(
    rawRecords(raw).map(({ srcMode, dstMode, srcOid, dstOid, path }) => [
      path,
      `${srcMode}:${srcOid}..${dstMode}:${dstOid}`,
    ]),
  );
}

export interface DiffFile extends ChangedPath {
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface DiffRange {
  gitDir: string;
  /** Object stores to read alongside `gitDir`'s own. A fork request spans two caches, and lending the objects beats copying them between the two. */
  alternates?: string[];
  from: string;
  to: string;
}

export function alternatesEnv(alternates: string[] = []) {
  if (alternates.length === 0) return undefined;
  return {
    GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates
      .map((directory) => path.join(directory, 'objects'))
      .join(path.delimiter),
  };
}

/** Whether `descendant` contains `ancestor`. False as well when either object is gone, since a caller cannot build on a commit it cannot read. */
export function isAncestor(
  gitDir: string,
  ancestor: string,
  descendant: string,
) {
  return runGit({
    args: ['merge-base', '--is-ancestor', ancestor, descendant],
    gitDir,
  }).then(
    () => true,
    () => false,
  );
}

/** git's answer to a yes-or-no command: exit 0 is yes and exit 1 is no. Any other failure is thrown, so a git that could not answer is never read as no. */
async function gitAnswers(gitDir: string, args: string[]) {
  try {
    await runGit({ args, gitDir });
    return true;
  } catch (error) {
    if (error instanceof GitCommandFailedError && error.exitCode === 1)
      return false;
    throw error;
  }
}

/** Whether `descendant` contains `ancestor`, for a caller that must tell no from a failure: both commits must be readable. */
export function containsCommit(
  gitDir: string,
  ancestor: string,
  descendant: string,
) {
  return gitAnswers(gitDir, [
    'merge-base',
    '--is-ancestor',
    ancestor,
    descendant,
  ]);
}

/** Whether `oid` can be read from `gitDir`, as a fork's head cannot from its base until its pull ref has copied it there. */
export function hasObject(gitDir: string, oid: string) {
  return gitAnswers(gitDir, ['cat-file', '-e', oid]);
}

/** The commit both refs descend from, or null when their histories are unrelated. */
export async function mergeBase({
  gitDir,
  alternates,
  a,
  b,
}: {
  gitDir: string;
  alternates?: string[];
  a: string;
  b: string;
}): Promise<string | null> {
  const raw = await runGit({
    args: ['merge-base', '--end-of-options', a, b],
    gitDir,
    env: alternatesEnv(alternates),
  }).catch(() => '');

  return raw.trim() || null;
}

/** `--no-renames` keeps every record two fields wide, so a rename reads as a delete and an add rather than needing a third parse shape. */
export async function listDiffFiles({
  gitDir,
  alternates,
  from,
  to,
}: DiffRange): Promise<DiffFile[]> {
  const env = alternatesEnv(alternates);
  const range = ['--no-renames', '-z', '--end-of-options', from, to];

  const [numstat, raw] = await Promise.all([
    runGit({ args: ['diff', '--numstat', ...range], gitDir, env }),
    runGit({ args: ['diff', '--raw', '--no-abbrev', ...range], gitDir, env }),
  ]);

  return countedFiles(raw, numstat);
}

/** The paths of `--raw -z --no-renames` output with the line counts of the matching `--numstat -z`. */
export function countedFiles(raw: string, numstat: string): DiffFile[] {
  // git writes "-\t-" for the counts of a binary file
  const counts = new Map<string, Omit<DiffFile, keyof ChangedPath>>();
  for (const record of numstat.split('\0').filter(Boolean)) {
    const [additions, deletions, changed] = record.split('\t');
    if (changed === undefined) continue;
    counts.set(changed, {
      additions: Number(additions) || 0,
      deletions: Number(deletions) || 0,
      binary: additions === '-' && deletions === '-',
    });
  }

  return parseRawChanges(raw).map((change) => ({
    ...change,
    additions: 0,
    deletions: 0,
    binary: false,
    ...counts.get(change.path),
  }));
}

/** `git diff` of `from..to` as a patch, limited to one literal path when given. */
function patchArgs(
  from: string,
  to: string,
  path?: string,
  ignoreWhitespace?: boolean,
) {
  return [
    'diff',
    ...(ignoreWhitespace ? ['-w'] : []),
    '--no-renames',
    '--end-of-options',
    from,
    to,
    ...(path ? ['--', `:(literal)${path}`] : []),
  ];
}

/** `git patch-id --verbatim` of `from..to`: equal for two ranges that make the same change, whatever their commits. Whitespace counts, so re-indenting is a change. Empty for an empty diff. */
export async function diffIdentity({
  gitDir,
  alternates,
  from,
  to,
}: DiffRange) {
  return (
    await runGit({
      args: ['patch-id', '--verbatim'],
      gitDir,
      input: runGitReadable({
        args: patchArgs(from, to),
        gitDir,
        env: alternatesEnv(alternates),
      }),
    })
  ).split(' ')[0];
}

/** The patch text itself, streamed - a large review diff should not be buffered. */
export function streamDiffPatch({
  gitDir,
  alternates,
  from,
  to,
  path: only,
  ignoreWhitespace,
}: DiffRange & {
  path?: string;
  ignoreWhitespace?: boolean;
}): Readable {
  return runGitReadable({
    args: patchArgs(from, to, only, ignoreWhitespace),
    gitDir,
    env: alternatesEnv(alternates),
  });
}

/** `from..to` as one mailbox-style patch per commit, oldest first, as `git format-patch` writes it and `git am` reads it. */
export function streamFormatPatch({
  gitDir,
  alternates,
  from,
  to,
}: DiffRange): Readable {
  return runGitReadable({
    args: [
      'format-patch',
      '--stdout',
      '--no-renames',
      '--end-of-options',
      `${from}..${to}`,
    ],
    gitDir,
    env: alternatesEnv(alternates),
  });
}

export interface DiffLine {
  kind: ' ' | '+' | '-';
  /** Line number on the base side; for an added line, the base line it comes before. */
  old: number;
  /** Line number on the head side; for a deleted line, the head line it comes before. */
  new: number;
  text: string;
}

export interface Hunk {
  /** First and last line each side shows, context included. */
  deletions: [number, number];
  additions: [number, number];
  lines: DiffLine[];
}

/** One file's diff as hunks of numbered lines. Empty for a binary file or a path the diff does not touch. */
export async function fileHunks({
  gitDir,
  alternates,
  from,
  to,
  path: only,
}: DiffRange & { path: string }): Promise<Hunk[]> {
  const patch = await runGit({
    args: patchArgs(from, to, only),
    gitDir,
    env: alternatesEnv(alternates),
  });
  return parseHunks(patch);
}

/** The hunks of several files from one diff, keyed by path. A path the diff does not touch is absent, as is one git has to quote. */
export async function hunksByPath({
  gitDir,
  alternates,
  from,
  to,
  paths,
}: DiffRange & { paths: string[] }): Promise<Map<string, Hunk[]>> {
  const patch = await runGit({
    args: [
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-renames',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      '--end-of-options',
      from,
      to,
      '--',
      ...paths.map((only) => `:(literal)${only}`),
    ],
    gitDir,
    env: alternatesEnv(alternates),
  });
  const byHeader = new Map(paths.map((only) => [`a/${only} b/${only}`, only]));
  const hunks = new Map<string, Hunk[]>();
  // Every row of a hunk starts with a space, a sign or a backslash, so this only ever splits between files.
  for (const section of patch.split(/^diff --git /m).slice(1)) {
    const only = byHeader.get(section.slice(0, section.indexOf('\n')));
    if (only) hunks.set(only, parseHunks(section));
  }
  return hunks;
}

/** Hunk bodies are read by their header's counts rather than by prefix, since a removed line reading `-- x` looks like a file header. */
export function parseHunks(patch: string): Hunk[] {
  const hunks: Hunk[] = [];
  const rows = patch.split('\n');
  for (let index = 0; index < rows.length; index++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(
      rows[index],
    );
    if (!header) continue;

    let [old, remainingOld, next, remainingNew] = [
      Number(header[1]),
      Number(header[2] ?? 1),
      Number(header[3]),
      Number(header[4] ?? 1),
    ];
    const hunk: Hunk = {
      deletions: [old, old + remainingOld - 1],
      additions: [next, next + remainingNew - 1],
      lines: [],
    };
    while ((remainingOld > 0 || remainingNew > 0) && index + 1 < rows.length) {
      const row = rows[++index];
      const kind = row[0];
      if (kind !== ' ' && kind !== '+' && kind !== '-') continue;
      hunk.lines.push({ kind, old, new: next, text: row.slice(1) });
      if (kind !== '+') [old, remainingOld] = [old + 1, remainingOld - 1];
      if (kind !== '-') [next, remainingNew] = [next + 1, remainingNew - 1];
    }
    hunks.push(hunk);
  }
  return hunks;
}
