import type { RepositoryBlob } from "@/types/pull-request";

/** A file's text at `ref` from a repository's blob endpoint; null when it cannot be read, is binary, or is too large to come back inline. */
export async function readTextBlob(
  blobUrl: string,
  path: string,
  ref: string,
): Promise<string | null> {
  const response = await fetch(
    `${blobUrl}?${new URLSearchParams({ path, ref })}`,
    { credentials: "include" },
  ).catch(() => null);
  if (!response?.ok) return null;
  // a body cut off mid-transfer fails here rather than at the fetch
  const blob = (await response
    .json()
    .catch(() => null)) as RepositoryBlob | null;
  return blob?.encoding === "utf-8" && blob.content !== null
    ? blob.content
    : null;
}
