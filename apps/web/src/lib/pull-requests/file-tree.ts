import type { PullRequestFile } from "@/types/pull-request";

export type FileTreeFile = {
  kind: "file";
  path: string;
  name: string;
  additions: number;
  deletions: number;
};

export type FileTreeFolder = {
  kind: "folder";
  path: string;
  name: string;
  children: FileTreeNode[];
};

export type FileTreeNode = FileTreeFile | FileTreeFolder;

/** The changed files as nested folders, folders before files and each by name. A folder holding only one folder is one row (`apps/sync`), as GitHub's tree shows it. `filter` keeps the paths containing it, case-insensitively, and the folders above them. */
export function buildFileTree(
  files: Pick<PullRequestFile, "path" | "additions" | "deletions">[],
  filter: string,
): FileTreeNode[] {
  const needle = filter.toLowerCase();
  const root: FileTreeFolder = {
    kind: "folder",
    path: "",
    name: "",
    children: [],
  };
  for (const file of files) {
    if (!file.path.toLowerCase().includes(needle)) continue;
    const parts = file.path.split("/");
    let folder = root;
    for (const part of parts.slice(0, -1)) {
      const path = folder.path ? `${folder.path}/${part}` : part;
      let next = folder.children.find(
        (node): node is FileTreeFolder =>
          node.kind === "folder" && node.path === path,
      );
      if (!next) {
        next = { kind: "folder", path, name: part, children: [] };
        folder.children.push(next);
      }
      folder = next;
    }
    folder.children.push({
      kind: "file",
      path: file.path,
      name: parts.at(-1)!,
      additions: file.additions,
      deletions: file.deletions,
    });
  }
  return arrange(root.children);
}

function arrange(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes
    .map((node) => {
      if (node.kind === "file") return node;
      let folder = node;
      while (
        folder.children.length === 1 &&
        folder.children[0].kind === "folder"
      ) {
        const only = folder.children[0];
        folder = { ...only, name: `${folder.name}/${only.name}` };
      }
      return { ...folder, children: arrange(folder.children) };
    })
    .sort((a, b) =>
      a.kind === b.kind
        ? a.name.localeCompare(b.name)
        : a.kind === "folder"
          ? -1
          : 1,
    );
}
