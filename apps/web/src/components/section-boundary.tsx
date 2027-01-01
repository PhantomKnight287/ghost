"use client";

import { catchError } from "next/error";

import { retryAfterOf } from "@/lib/api/rate-limited";

/** Keeps the failure of one section, such as a refused request, to that section: the rest of the page stands without it. Goes around the `<Suspense>` the section streams in behind. */
export const SectionBoundary = catchError<{
  /** What is missing, as in "Could not load the contributors". */
  name: string;
}>(function SectionError({ name }, { error, retry }) {
  const wait = retryAfterOf((error as { digest?: string } | null)?.digest);
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Could not load {name}.{" "}
      {wait === null ? (
        <button
          type="button"
          className="text-primary hover:underline"
          onClick={retry}
        >
          Try again
        </button>
      ) : (
        `Too many requests, try again in ${wait} seconds.`
      )}
    </p>
  );
});
