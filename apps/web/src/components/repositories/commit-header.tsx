import type { ReactNode } from "react";

import { Link } from "@/components/link";
import { FromNowHoverCard } from "@/components/from-now-card";
import { CommitVerificationBadge } from "@/components/repositories/commit-verification";
import { Button } from "@/components/ui/button";
import type { components } from "@/lib/api/v1";

export function CommitHeader({
  commit,
  browseHref,
  children,
}: {
  commit: components["schemas"]["GetRepositoryCommitResponseDTO"];
  browseHref: string;
  /** Shown before the link to the files. */
  children?: ReactNode;
}) {
  return (
    <div className="rounded-lg border">
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="font-semibold wrap-anywhere">{commit.subject}</h2>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <span>
              {commit.authorName} committed{" "}
              <FromNowHoverCard date={commit.committedAt} />
            </span>
            <code className="text-xs">{commit.sha.slice(0, 7)}</code>
            <CommitVerificationBadge verification={commit.verification} />
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {children}
          <Button variant="outline" size="sm" asChild>
            <Link href={browseHref}>Browse files</Link>
          </Button>
        </div>
      </div>

      {commit.body && (
        <pre className="border-t px-4 py-3 text-xs whitespace-pre-wrap wrap-anywhere">
          {commit.body}
        </pre>
      )}
    </div>
  );
}
