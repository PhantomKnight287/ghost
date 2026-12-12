"use client";

import { useState } from "react";
import { cn } from "cn";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { buildFileTree } from "@/lib/pull-requests/file-tree";
import type { FileViewedState, PullRequestFile } from "@/types/pull-request";

export function FileTree({
  files,
  viewed,
  current,
  onToggleViewed,
  onSelect,
}: {
  files: PullRequestFile[];
  viewed: Record<string, FileViewedState>;
  current: string | null;
  onToggleViewed?: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const folders = buildFileTree(files, filter);

  return (
    <div className="rounded-lg border">
      <div className="border-b p-2">
        <label className="sr-only" htmlFor="file-tree-filter">
          Filter changed files
        </label>
        <Input
          id="file-tree-filter"
          value={filter}
          placeholder="Filter changed files"
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      {folders.length === 0 && (
        <p className="p-3 text-sm text-muted-foreground">
          No changed files match.
        </p>
      )}
      {folders.map((folder) => (
        <div key={folder.path}>
          {folder.path && (
            <div className="px-3 pt-2 font-mono text-[11px] text-muted-foreground">
              {folder.path}
            </div>
          )}
          {folder.files.map((file) => (
            <div
              key={file.path}
              className={cn(
                "flex items-center gap-2 px-3 py-1",
                file.path === current && "bg-accent",
              )}
            >
              {onToggleViewed && (
                <Checkbox
                  aria-label={`Viewed ${file.path}`}
                  checked={viewed[file.path] === "VIEWED"}
                  onCheckedChange={() => onToggleViewed(file.path)}
                />
              )}
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left font-mono text-xs"
                onClick={() => onSelect(file.path)}
              >
                {file.name}
              </button>
              {viewed[file.path] === "DISMISSED" && (
                // A dot rather than the phrase, so a narrow tree keeps room for the file name; the header carries the words.
                <span
                  title="Changed since last view"
                  className="size-1.5 shrink-0 rounded-full bg-amber-500"
                >
                  <span className="sr-only">Changed since last view</span>
                </span>
              )}
              <span className="font-mono text-xs">
                <span className="text-emerald-500">+{file.additions}</span>{" "}
                <span className="text-red-500">−{file.deletions}</span>
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
