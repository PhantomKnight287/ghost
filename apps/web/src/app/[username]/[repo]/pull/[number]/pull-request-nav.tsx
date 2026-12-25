"use client";

import { usePathname } from "next/navigation";
import { DiffStat } from "@/components/diffs/diff-stat";
import { TabLink } from "@/components/tab-link";

export function PullRequestNav({
  base,
  commitCount,
  changedFiles,
  additions,
  deletions,
}: {
  base: string;
  commitCount: number;
  changedFiles: number;
  additions: number;
  deletions: number;
}) {
  const pathname = usePathname();
  const tabs = [
    { href: base, label: "Overview", count: null },
    { href: `${base}/commits`, label: "Commits", count: commitCount },
    { href: `${base}/files`, label: "Files changed", count: changedFiles },
  ];

  return (
    // the tab labels carry counts, so on a phone the row wraps instead of pushing the whole page sideways
    <nav className="flex flex-wrap items-center gap-1 border-b">
      {tabs.map((tab) => (
        <TabLink
          key={tab.href}
          href={tab.href}
          active={
            tab.label === "Commits"
              ? pathname.startsWith(tab.href)
              : pathname === tab.href
          }
        >
          {tab.label}
          {tab.count !== null && (
            <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums">
              {tab.count}
            </span>
          )}
        </TabLink>
      ))}
      <DiffStat
        additions={additions}
        deletions={deletions}
        className="ml-auto"
      />
    </nav>
  );
}
