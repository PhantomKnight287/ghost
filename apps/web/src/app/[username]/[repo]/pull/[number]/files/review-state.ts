import type { FileViewedState } from "@/types/pull-request";

import type { DiffStyle } from "./review-bar";

export const nextViewedState = (before: FileViewedState): FileViewedState =>
  before === "VIEWED" ? "UNVIEWED" : "VIEWED";

/** An action settles with its errors rather than throwing, so a refusal is read off the result. */
export async function viewedToggleFailed(
  request: Promise<
    { serverError?: unknown; validationErrors?: unknown } | undefined
  >,
) {
  return request.then(
    (result) =>
      result?.serverError !== undefined || Boolean(result?.validationErrors),
    () => true,
  );
}

/** Numbers each file's toggles, so only the latest of a file may put its state back. */
export function createToggleTickets() {
  const latest: Record<string, number> = {};
  return {
    start: (path: string) => (latest[path] = (latest[path] ?? 0) + 1),
    isLatest: (path: string, ticket: number) => latest[path] === ticket,
  };
}

export const readDiffStyle = (stored: string | null): DiffStyle =>
  stored === "unified" ? "unified" : "split";

/** The path of the topmost file in the band under the bar; undefined while none is in it, which keeps the current one. */
export function topmostFile(
  entries: {
    isIntersecting: boolean;
    boundingClientRect: { top: number };
    target: unknown;
  }[],
  elements: Map<string, unknown>,
) {
  const seen = entries.filter((entry) => entry.isIntersecting);
  if (seen.length === 0) return undefined;
  const top = seen.reduce((a, b) =>
    a.boundingClientRect.top <= b.boundingClientRect.top ? a : b,
  );
  return (
    [...elements].find(([, element]) => element === top.target)?.[0] ?? null
  );
}
