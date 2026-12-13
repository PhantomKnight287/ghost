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

/** Sends each file's toggles one after another, so the server sees them in order, and answers a failed one with the state the server last confirmed; undefined while a later toggle of the file is still to settle. */
export function createViewedQueue(confirmed: Map<string, FileViewedState>) {
  const tails = new Map<string, Promise<unknown>>();
  const latest = new Map<string, number>();
  return (
    path: string,
    after: FileViewedState,
    send: () => Promise<boolean>,
  ) => {
    const ticket = (latest.get(path) ?? 0) + 1;
    latest.set(path, ticket);
    const settled = (tails.get(path) ?? Promise.resolve()).then(async () => {
      const failed = await send();
      if (!failed) confirmed.set(path, after);
      return {
        failed,
        restore:
          failed && latest.get(path) === ticket
            ? confirmed.get(path)
            : undefined,
      };
    });
    tails.set(path, settled);
    return settled;
  };
}

/** Whether a key pressed on `target` is typing, which a page shortcut must leave alone. */
export const isTypingTarget = (
  target: { tagName?: string; isContentEditable?: boolean } | null,
) =>
  Boolean(target?.isContentEditable) ||
  ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName ?? "");

/** `T` on its own, as GitHub binds it: jump to the file filter. */
export const isFilterShortcut = (event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}) =>
  event.key.toLowerCase() === "t" &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey;

type Side = "additions" | "deletions";

/** The lines a comment form is open on, as the diff highlights them; nothing while no form is open. */
export const selectionOf = (
  target: {
    path: string;
    side: Side;
    line: number;
    startSide?: Side | null;
    startLine?: number | null;
  } | null,
) =>
  target
    ? {
        [target.path]: {
          start: target.startLine ?? target.line,
          side: target.startSide ?? target.side,
          end: target.line,
          endSide: target.side,
        },
      }
    : {};

/** A record keyed by file path with no prototype, so a file named `__proto__` or `constructor` is a key like any other. */
export const byPath = <T>() => Object.create(null) as Record<string, T>;

export const readDiffStyle = (stored: string | null): DiffStyle =>
  stored === "unified" ? "unified" : "split";

/** The path of the topmost file in the band under the bar; undefined while none is in it, which keeps the current one. */
export function topmostFile<Element>(
  band: Set<Element>,
  elements: Map<string, Element>,
  topOf: (element: Element) => number,
) {
  let topmost: { path: string; top: number } | undefined;
  for (const [path, element] of elements) {
    if (!band.has(element)) continue;
    const top = topOf(element);
    if (!topmost || top < topmost.top) topmost = { path, top };
  }
  return topmost?.path;
}
