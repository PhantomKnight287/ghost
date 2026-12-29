"use client";

import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ThreadStateIcon } from "@/components/thread-state";
import { referencedThread, referencedThreadKey } from "@/lib/references";

/** A mentioned issue or pull request, by its current title and state. Until those arrive, or when the reader cannot see it, it stays as it was typed. */
export function ReferenceLink({
  reference,
  href,
  children,
}: {
  /** `owner/repo#number`, whichever way it was typed. */
  reference: string;
  href: string;
  /** The reference as typed. */
  children: ReactNode;
}) {
  const { data: thread } = useQuery({
    queryKey: referencedThreadKey(reference),
    queryFn: () => referencedThread(reference),
    staleTime: 30_000,
    // The text reads fine without it, so a failure is not worth another round.
    retry: false,
  });
  if (!thread) return <a href={href}>{children}</a>;
  const { title, state, isDraft, isPullRequest } = thread;
  return (
    <a
      // As typed, a reference does not say which of the two it names, so it leads to the issue, which redirects.
      href={isPullRequest ? href.replace(/\/issues\/(\d+)$/, "/pull/$1") : href}
      className="reference"
    >
      {/* On the icon, not as hidden text, which copying the sentence would bring along. */}
      <span
        role="img"
        aria-label={`${isDraft && state === "open" ? "draft" : state} ${isPullRequest ? "pull request" : "issue"}`}
      >
        <ThreadStateIcon
          isPullRequest={isPullRequest}
          isDraft={isDraft}
          state={state}
          className="mr-1 inline size-[1.15em] align-[-0.2em]"
        />
      </span>
      {title} <span className="reference-number">{children}</span>
    </a>
  );
}
