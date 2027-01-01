"use client";

import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";

import { Link } from "@/components/link";
import type { CountedDiffFile } from "@/types/diffs";

import { DiffStat } from "./diff-stat";

export type DiffStyle = "split" | "unified";

/** This page with whitespace hiding toggled, every other parameter kept. */
export function whitespaceHref(
  pathname: string,
  search: URLSearchParams,
  ignoreWhitespace: boolean,
) {
  const params = new URLSearchParams(search);
  if (ignoreWhitespace) params.delete("w");
  else params.set("w", "1");
  return params.size > 0 ? `${pathname}?${params}` : pathname || "?";
}

/** The strip pinned above a diff: how much there is or how much is viewed, how the diff is laid out, and whatever the page adds at its end. */
export function DiffBar({
  viewedCount,
  files,
  diffStyle,
  onDiffStyle,
  ignoreWhitespace,
  children,
}: {
  /** Null where files are not marked as viewed, which shows what changed instead. */
  viewedCount: number | null;
  files: CountedDiffFile[];
  diffStyle: DiffStyle;
  onDiffStyle: (style: DiffStyle) => void;
  /** Left out where the diff cannot leave whitespace out. */
  ignoreWhitespace?: boolean;
  children?: ReactNode;
}) {
  // both are null outside the app router, as when rendered on its own
  const pathname = usePathname() ?? "";
  const search = useSearchParams() ?? new URLSearchParams();
  const total = files.length;

  return (
    <div
      data-slot="diff-bar"
      className="sticky top-(--header-height) z-10 flex h-(--bar-height) items-center gap-x-4 border-b bg-background/90 backdrop-blur"
    >
      {viewedCount === null && (
        <div className="flex items-center gap-3 text-sm">
          <span className="text-muted-foreground">
            {total} changed file{total === 1 ? "" : "s"}
          </span>
          <DiffStat
            additions={files.reduce((sum, file) => sum + file.additions, 0)}
            deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
          />
        </div>
      )}
      {viewedCount !== null && total > 0 && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <progress
            value={viewedCount}
            max={total}
            aria-hidden
            className="hidden h-1.5 w-24 md:block [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
          />
          <span>
            {viewedCount} / {total} viewed
          </span>
        </div>
      )}

      <div className="ml-auto flex items-center gap-3">
        {ignoreWhitespace !== undefined && (
          <Link
            href={whitespaceHref(pathname, search, ignoreWhitespace)}
            replace
            scroll={false}
            aria-current={ignoreWhitespace}
            className="hidden items-center gap-2 text-sm text-muted-foreground hover:text-foreground aria-[current=true]:text-foreground md:flex"
          >
            <span
              aria-hidden
              className="flex size-4 items-center justify-center rounded-[4px] border border-input text-[10px] leading-none in-aria-[current=true]:border-primary in-aria-[current=true]:bg-primary in-aria-[current=true]:text-primary-foreground"
            >
              {ignoreWhitespace && "✓"}
            </span>
            Hide whitespace
          </Link>
        )}

        <div className="hidden rounded-md border md:flex">
          {(
            [
              ["split", "Split"],
              ["unified", "Unified"],
            ] as const
          ).map(([style, label]) => (
            <button
              key={style}
              type="button"
              aria-pressed={diffStyle === style}
              onClick={() => onDiffStyle(style)}
              className="px-2.5 py-1 text-sm text-muted-foreground first:rounded-l-md last:rounded-r-md aria-pressed:bg-muted aria-pressed:text-foreground"
            >
              {label}
            </button>
          ))}
        </div>

        {children}
      </div>
    </div>
  );
}
