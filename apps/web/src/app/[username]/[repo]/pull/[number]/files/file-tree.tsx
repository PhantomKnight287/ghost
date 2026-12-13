"use client";

import { ChevronRight, Folder, FolderOpen } from "lucide-react";
import { type Ref, useState } from "react";
import { cn } from "cn";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  buildFileTree,
  type FileTreeNode,
} from "@/lib/pull-requests/file-tree";
import type { FileViewedState, PullRequestFile } from "@/types/pull-request";

type TreeActions = {
  viewed: Record<string, FileViewedState>;
  current: string | null;
  onToggleViewed?: (path: string) => void;
  onSelect: (path: string) => void;
};

export function FileTree({
  files,
  filterRef,
  ...actions
}: TreeActions & {
  files: PullRequestFile[];
  filterRef?: Ref<HTMLInputElement>;
}) {
  const [filter, setFilter] = useState("");
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const nodes = buildFileTree(files, filter);

  return (
    <div className="rounded-lg border">
      <div className="border-b p-2">
        <label className="sr-only" htmlFor="file-tree-filter">
          Filter changed files
        </label>
        <Input
          ref={filterRef}
          id="file-tree-filter"
          value={filter}
          aria-keyshortcuts="T"
          placeholder="Filter changed files (T)"
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      {nodes.length === 0 ? (
        <p className="p-3 text-sm text-muted-foreground">
          No changed files match.
        </p>
      ) : (
        <ul aria-label="Changed files" className="py-1">
          <FileTreeNodes
            nodes={nodes}
            depth={0}
            // A filter opens every folder, so a match is never hidden in one closed earlier.
            closed={filter ? new Set() : closed}
            onToggleFolder={(path) =>
              setClosed((previous) => {
                const next = new Set(previous);
                if (!next.delete(path)) next.add(path);
                return next;
              })
            }
            {...actions}
          />
        </ul>
      )}
    </div>
  );
}

/** One level of the tree; folders in `closed` show their row and hide what is inside. */
export function FileTreeNodes({
  nodes,
  depth,
  closed,
  onToggleFolder,
  ...actions
}: TreeActions & {
  nodes: FileTreeNode[];
  depth: number;
  closed: ReadonlySet<string>;
  onToggleFolder: (path: string) => void;
}) {
  const { viewed, current, onToggleViewed, onSelect } = actions;
  const indent = { paddingLeft: `${depth * 12 + 8}px` };
  return nodes.map((node) => {
    if (node.kind === "folder") {
      const open = !closed.has(node.path);
      const Icon = open ? FolderOpen : Folder;
      return (
        <li key={node.path}>
          <button
            type="button"
            aria-expanded={open}
            style={indent}
            className="flex w-full items-center gap-1.5 py-1 pr-3 text-left font-mono text-xs text-muted-foreground hover:bg-muted"
            onClick={() => onToggleFolder(node.path)}
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                open && "rotate-90",
              )}
            />
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{node.name}</span>
          </button>
          {open && (
            <ul>
              <FileTreeNodes
                nodes={node.children}
                depth={depth + 1}
                closed={closed}
                onToggleFolder={onToggleFolder}
                {...actions}
              />
            </ul>
          )}
        </li>
      );
    }
    return (
      <li
        key={node.path}
        style={indent}
        className={cn(
          "flex items-center gap-2 py-1 pr-3",
          node.path === current && "bg-accent",
        )}
      >
        {onToggleViewed && (
          <Checkbox
            aria-label={`Viewed ${node.path}`}
            checked={viewed[node.path] === "VIEWED"}
            onCheckedChange={() => onToggleViewed(node.path)}
          />
        )}
        <button
          type="button"
          aria-current={node.path === current || undefined}
          className="min-w-0 flex-1 truncate text-left font-mono text-xs"
          onClick={() => onSelect(node.path)}
        >
          {node.name}
        </button>
        {viewed[node.path] === "DISMISSED" && (
          // A dot rather than the phrase, so a narrow tree keeps room for the file name; the header carries the words.
          <span
            title="Changed since last view"
            className="size-1.5 shrink-0 rounded-full bg-amber-500"
          >
            <span className="sr-only">Changed since last view</span>
          </span>
        )}
        <span className="font-mono text-xs">
          <span className="text-emerald-500">+{node.additions}</span>{" "}
          <span className="text-red-500">−{node.deletions}</span>
        </span>
      </li>
    );
  });
}
