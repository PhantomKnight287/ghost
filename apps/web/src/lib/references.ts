import {
  findReferences,
  parseReferences,
  type Reference,
} from "@ghost/references";

import { apiClient, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/v1";

export type ReferencedThread = components["schemas"]["ReferencedThreadDTO"];

/** Where React Query keeps the thread `owner/repo#number` names, for the server to fill and the page to read. */
export const referencedThreadKey = (reference: string) => [
  "referenced-thread",
  reference,
];

/** The most the API takes at once. */
const BATCH = 50;
/** The longest one the API takes. One bad reference would fail everyone else's in its batch. */
const MAX_LENGTH = 200;
/** Long enough for every reference on a page to ask before the request goes out. */
const GATHER_MS = 10;

let waiting = new Map<string, PromiseWithResolvers<ReferencedThread | null>>();

/** Marks a link `remarkReferences` made. An author can write any attribute, but not this value, which is made anew for each process and never reaches the page. */
const MARK = `${Math.random()} `;
export const markReference = (reference: string) => `${MARK}${reference}`;

/** The reference a marked link names, or null for a link an author wrote and for a reference the API would refuse. */
export function markedReference(mark: string | undefined) {
  if (!mark?.startsWith(MARK)) return null;
  const reference = mark.slice(MARK.length);
  return referenceUrl(reference) && reference;
}

/** `owner/repo#number`, for a reference written in text that lives in `repository`. */
export const fullReference = (
  { owner, repo, number }: Extract<Reference, { kind: "issue" }>,
  repository: { username: string; repo: string },
) => `${owner ?? repository.username}/${repo ?? repository.repo}#${number}`;

/** Every issue and pull request `texts` mention, each once, in the batches the API takes. */
export function referenceBatches(
  texts: (string | null | undefined)[],
  repository: { username: string; repo: string },
) {
  const references = new Set(
    texts
      .flatMap((text) => parseReferences(text ?? ""))
      .flatMap((reference) =>
        reference.kind === "issue"
          ? [fullReference(reference, repository)]
          : [],
      )
      .filter(referenceUrl),
  );
  return batchesOf([...references]);
}

const batchesOf = <T>(all: T[]) =>
  Array.from({ length: Math.ceil(all.length / BATCH) }, (_, index) =>
    all.slice(index * BATCH, (index + 1) * BATCH),
  );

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
  for (const batch of batchesOf(asked)) {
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
