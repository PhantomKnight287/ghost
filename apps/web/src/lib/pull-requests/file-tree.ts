import type { PullRequestFile } from "@/types/pull-request";

export type FileTreeFolder = {
  path: string;
  files: { path: string; name: string; additions: number; deletions: number }[];
};

export function buildFileTree(
  files: Pick<PullRequestFile, "path" | "additions" | "deletions">[],
  filter: string,
): FileTreeFolder[] {
  const needle = filter.toLowerCase();
  const folders = new Map<string, FileTreeFolder["files"]>();
  for (const file of files) {
    if (!file.path.toLowerCase().includes(needle)) continue;
    const slash = file.path.lastIndexOf("/");
    const folder = file.path.slice(0, Math.max(slash, 0));
    const entries = folders.get(folder) ?? [];
    entries.push({
      path: file.path,
      name: file.path.slice(slash + 1),
      additions: file.additions,
      deletions: file.deletions,
    });
    folders.set(folder, entries);
  }
  return [...folders]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, entries]) => ({
      path,
      files: entries.sort((a, b) => a.name.localeCompare(b.name)),
    }));
}
