import { findReferences } from "@ghost/references";

import { apiClient, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/v1";

export type ReferencedThread = components["schemas"]["ReferencedThreadDTO"];

/** The most the API takes at once. */
const BATCH = 50;
/** The longest one the API takes. One bad reference would fail everyone else's in its batch. */
const MAX_LENGTH = 200;
/** Long enough for every reference on a page to ask before the request goes out. */
const GATHER_MS = 10;

let waiting = new Map<string, PromiseWithResolvers<ReferencedThread | null>>();

/** Where `owner/repo#number` leads, or null when it is not one reference, whole. */
export function referenceUrl(reference: string) {
  const [found, ...others] = findReferences(reference);
  return found?.kind === "issue" &&
    found.owner &&
    found.repo &&
    others.length === 0 &&
    found.length === reference.length &&
    reference.length <= MAX_LENGTH
    ? `/${found.owner}/${found.repo}/issues/${found.number}`
    : null;
}

/** The issue or pull request `owner/repo#number` names, or null when there is none the reader can see. Everything asked for at about the same time shares one request. */
export function referencedThread(reference: string) {
  if (waiting.size === 0) setTimeout(flush, GATHER_MS);
  const asked =
    waiting.get(reference) ?? Promise.withResolvers<ReferencedThread | null>();
  waiting.set(reference, asked);
  return asked.promise;
}

function flush() {
  const asked = [...waiting];
  waiting = new Map();
  for (let start = 0; start < asked.length; start += BATCH) {
    const batch = asked.slice(start, start + BATCH);
    unwrap(
      apiClient.GET("/api/references", {
        params: {
          query: { references: batch.map(([reference]) => reference).join() },
        },
      }),
    ).then(
      ({ threads }) => {
        const found = new Map(
          threads.map((thread) => [thread.reference, thread]),
        );
        for (const [reference, { resolve }] of batch)
          resolve(found.get(reference) ?? null);
      },
      (error: unknown) => {
        for (const [, { reject }] of batch) reject(error);
      },
    );
  }
}
