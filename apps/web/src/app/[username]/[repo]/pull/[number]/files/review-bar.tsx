"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export type DiffStyle = "split" | "unified";

const subscribeToNothing = () => () => {};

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

/** The strip pinned above the diff: viewed progress, how the diff is laid out, and the review form. */
export function ReviewBar({
  viewedCount,
  total,
  diffStyle,
  onDiffStyle,
  ignoreWhitespace,
  review,
  reviewOpen,
  onReviewOpenChange,
  pendingCount,
}: {
  /** Null when signed out, which has no viewed state to count. */
  viewedCount: number | null;
  total: number;
  diffStyle: DiffStyle;
  onDiffStyle: (style: DiffStyle) => void;
  ignoreWhitespace: boolean;
  /** The form that submits a review; null when the viewer cannot review. */
  review: ReactNode | null;
  /** Whether the review popover is open; held by the owner of the form, which closes it once the review is sent. */
  reviewOpen?: boolean;
  onReviewOpenChange?: (open: boolean) => void;
  pendingCount: number;
}) {
  // both are null outside the app router, as when rendered on its own
  const pathname = usePathname() ?? "";
  const search = useSearchParams() ?? new URLSearchParams();
  // The form stays mounted in a node of its own that the popover borrows while open, so closing it drops neither an upload nor a submit still in flight.
  const [held] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );

  return (
    <div
      data-slot="review-bar"
      className="sticky top-(--header-height) z-10 flex h-(--bar-height) items-center gap-x-4 border-b bg-background/90 backdrop-blur"
    >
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

        {review !== null && (
          <Popover open={reviewOpen} onOpenChange={onReviewOpenChange}>
            <PopoverTrigger asChild>
              <Button size="sm">
                Review changes{pendingCount > 0 && ` (${pendingCount})`}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="w-[min(32rem,90vw)] p-0"
              ref={(element) => {
                if (element && held) element.append(held);
              }}
            />
          </Popover>
        )}
        {review !== null && hydrated && held && createPortal(review, held)}
      </div>
    </div>
  );
}
