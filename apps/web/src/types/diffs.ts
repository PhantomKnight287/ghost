import type {
  DiffLineAnnotation,
  SelectedLineRange,
} from "@pierre/diffs/react";
import type { ReactNode } from "react";

export type DiffFile = {
  status: string;
  path: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
  /** Pinned commit on each side, null on a side where the path is no submodule. */
  submodule?: { from: string | null; to: string | null } | null;
};

/** A changed file whose lines are counted, as every list of changed files has them. */
export type CountedDiffFile = DiffFile & {
  additions: number;
  deletions: number;
};

export type LineAnnotations = DiffLineAnnotation<ReactNode>[];

export type LineCommentHandler = (
  path: string,
  range: SelectedLineRange,
) => void;

/** Both sides of a file in full, which lets a diff open the unchanged lines between its hunks; null when either cannot be read. */
export type FileContentsLoader = (
  path: string,
) => Promise<{ oldContents: string; newContents: string } | null>;

export type LazyFileDiffsProps = {
  /** Patch endpoint of the commit or request, queried one `path` at a time. */
  patchUrl: string;
  files: DiffFile[];
  /** Rendered under the lines they point at, keyed by path. */
  annotations?: Record<string, LineAnnotations>;
  /** Shown in each file's header, keyed by path. */
  headers?: Record<string, ReactNode>;
  /** Shows a comment button in the gutter and receives the lines it picked. */
  onLineComment?: LineCommentHandler;
  /** The lines being commented on, keyed by path; every other file of a commentable diff shows no selection. */
  selected?: Record<string, SelectedLineRange>;
  /** Shows a button on each run of unchanged lines that opens them. */
  loadContents?: FileContentsLoader;
  diffStyle?: "split" | "unified";
  /** Files whose diff is folded to its header, keyed by path. */
  collapsed?: Record<string, boolean>;
  /** Shown after `headers` in each file's header, keyed by path. */
  headerActions?: Record<string, ReactNode>;
  /** Asks the patch endpoint to leave out whitespace-only changes. */
  ignoreWhitespace?: boolean;
  /** Receives each file's element, so the tree can scroll to and observe it. */
  fileRef?: (path: string) => (element: HTMLElement | null) => void;
};

export type LazyFileDiffProps = {
  patchUrl: string;
  file: DiffFile;
  annotations?: LineAnnotations;
  header?: ReactNode;
  onLineComment?: LineCommentHandler;
  selected?: SelectedLineRange;
  loadContents?: FileContentsLoader;
  diffStyle?: "split" | "unified";
  collapsed?: boolean;
  headerActions?: ReactNode;
  ignoreWhitespace?: boolean;
  fileRef?: (path: string) => (element: HTMLElement | null) => void;
};
