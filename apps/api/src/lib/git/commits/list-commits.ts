import { countedFiles, type DiffFile } from '../diff/diff.js';
import { runGit } from '../exec/run-git.js';

const RECORD = '\x1e';
const FIELD = '\x1f';
const SUMMARY_FORMAT = `--format=%H${FIELD}%ct${FIELD}%s`;
const FORMAT = `--format=${RECORD}%H${FIELD}%an${FIELD}%ae${FIELD}%ct${FIELD}%at${FIELD}%cn${FIELD}%ce${FIELD}%s${FIELD}%b`;

export interface Commit {
  sha: string;
  authorName: string;
  authorEmail: string;
  /** Committer timestamp, ISO 8601. */
  committedAt: string;
  /** Author timestamp, ISO 8601; differs from `committedAt` once a commit is rebased or amended. */
  authoredAt: string;
  committerName: string;
  committerEmail: string;
  subject: string;
  body: string;
}

export interface CommitSummary {
  sha: string;
  subject: string;
  /** Committer timestamp, ISO 8601. */
  committedAt: string;
}

/** A commit-ish a caller supplied, safe to hand git as a revision. */
export function isSha(value: string) {
  return /^[0-9a-f]{4,40}$/.test(value);
}

function parse(record: string): Commit | null {
  const [
    sha,
    authorName,
    authorEmail,
    committedAt,
    authoredAt,
    committerName,
    committerEmail,
    subject,
    body,
  ] = record.split(FIELD);
  if (!sha) return null;

  return {
    sha,
    authorName,
    authorEmail,
    committedAt: new Date(Number(committedAt) * 1000).toISOString(),
    authoredAt: new Date(Number(authoredAt) * 1000).toISOString(),
    committerName,
    committerEmail,
    subject,
    body: (body ?? '').trim(),
  };
}

/** Newest-first history of a ref, one page at a time. `cursor` is the sha to resume from, which stays correct as new commits land on top. */
export async function listCommits({
  gitDir,
  env,
  ref,
  path,
  limit,
  cursor,
  skip,
}: {
  gitDir: string;
  env?: Record<string, string>;
  /** A revision, or several such as `[tip, '^excluded']`. */
  ref: string | string[];
  path?: string;
  limit: number;
  cursor?: string;
  /** Commits to pass over first, newest first; how a caller reaches the oldest ones, since `--reverse` only reorders after `-n` has cut. */
  skip?: number;
}): Promise<{ commits: Commit[]; nextCursor: string | null }> {
  const args = [
    'log',
    FORMAT,
    // one extra row answers "is there another page" without a second walk
    '-n',
    String(limit + 1),
    ...(skip ? [`--skip=${skip}`] : []),
    '--end-of-options',
    ...(cursor ? [cursor] : [ref].flat()),
  ];
  if (path) args.push('--', path);

  const raw = await runGit({ args, gitDir, env });
  const commits = raw.split(RECORD).flatMap((record) => parse(record) ?? []);

  return {
    commits: commits.slice(0, limit),
    nextCursor: commits.length > limit ? commits[limit].sha : null,
  };
}

/** The commits named by `shas`, keyed by sha, in one git process. Every sha must name a commit in `gitDir`. */
export async function readCommitsBySha({
  gitDir,
  shas,
}: {
  gitDir: string;
  shas: string[];
}): Promise<Map<string, Commit>> {
  if (shas.length === 0) return new Map();
  const raw = await runGit({
    args: ['log', '--no-walk=unsorted', FORMAT, '--end-of-options', ...shas],
    gitDir,
  });
  return new Map(
    raw
      .split(RECORD)
      .flatMap((record) => parse(record) ?? [])
      .map((commit) => [commit.sha, commit]),
  );
}

/** One commit with the paths it changed, or null when the sha is unknown. */
export async function readCommit({
  gitDir,
  sha,
}: {
  gitDir: string;
  sha: string;
}): Promise<(Commit & { files: DiffFile[] }) | null> {
  const raw = await runGit({
    args: ['show', '-s', FORMAT, '--end-of-options', sha],
    gitDir,
  }).catch(() => '');

  const commit = parse(raw.split(RECORD)[1] ?? '');
  if (!commit) return null;

  const [raws, numstat] = await Promise.all(
    [['--raw', '--no-abbrev'], ['--numstat']].map((form) =>
      runGit({
        args: [
          'show',
          ...form,
          '--format=',
          '-z',
          '--no-renames',
          // a merge shows nothing without this, and its first-parent diff is what a reader expects to see
          '--first-parent',
          '--end-of-options',
          commit.sha,
        ],
        gitDir,
      }),
    ),
  );

  return { ...commit, files: countedFiles(raws!, numstat!) };
}

/** One file's diff in a commit, against its first parent as `readCommit` lists it, or null when the sha is unknown. Empty when only whitespace changed and that is ignored. */
export function readCommitFileDiff({
  gitDir,
  sha,
  path,
  ignoreWhitespace,
}: {
  gitDir: string;
  sha: string;
  path: string;
  ignoreWhitespace?: boolean;
}): Promise<string | null> {
  return runGit({
    args: [
      'show',
      '--format=',
      '--patch',
      '--no-renames',
      '--first-parent',
      ...(ignoreWhitespace ? ['-w'] : []),
      '--end-of-options',
      sha,
      '--',
      `:(literal)${path}`,
    ],
    gitDir,
  }).catch(() => null);
}

/** The newest commit touching `path`, or the tip of `ref` when no path is given. Null when the ref has no history. */
export async function readCommitSummary({
  gitDir,
  ref,
  path,
}: {
  gitDir: string;
  ref: string;
  path?: string;
}): Promise<CommitSummary | null> {
  const args = ['log', '-1', SUMMARY_FORMAT, '--end-of-options', ref];
  if (path) args.push('--', path);

  const raw = await runGit({ args, gitDir }).catch(() => '');
  const [sha, committedAt, subject] = raw.trim().split(FIELD);
  if (!sha) return null;

  return {
    sha,
    subject,
    committedAt: new Date(Number(committedAt) * 1000).toISOString(),
  };
}

/** Every sha in `range`, in the order `git log` lists them: newest first. */
export async function listCommitShas({
  gitDir,
  range,
  env,
}: {
  gitDir: string;
  range: string;
  env?: Record<string, string>;
}) {
  const shas = await runGit({
    args: ['rev-list', '--end-of-options', range],
    gitDir,
    env,
  });
  return shas.split('\n').filter(Boolean);
}

export async function countCommits({
  gitDir,
  range,
  path,
  env,
}: {
  gitDir: string;
  range: string;
  path?: string;
  env?: Record<string, string>;
}) {
  const count = await runGit({
    args: [
      'rev-list',
      '--count',
      '--end-of-options',
      range,
      ...(path ? ['--', path] : []),
    ],
    gitDir,
    env,
  });
  return Number(count.trim()) || 0;
}
