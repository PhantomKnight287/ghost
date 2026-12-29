import {
  dehydrate,
  HydrationBoundary,
  QueryClient,
} from "@tanstack/react-query";
import type { ReactNode } from "react";

import { createServerClient } from "@/lib/api/server";
import { referenceBatches, referencedThreadKey } from "@/lib/references";

/** Looks up what `texts` mention before the page is sent, so references inside carry their titles from the first paint. One missed here, or a lookup that fails, is left for the browser. */
export async function ReferencedThreads({
  repository,
  texts,
  children,
}: {
  /** Where the texts live. */
  repository: { username: string; repo: string };
  texts: (string | null | undefined)[];
  children: ReactNode;
}) {
  const batches = referenceBatches(texts, repository);
  if (batches.length === 0) return children;
  const client = await createServerClient();
  const cache = new QueryClient();
  await Promise.all(
    batches.map(async (references) => {
      // Titles are an extra: without them the page still reads, so nothing here may fail it.
      const { data } = await client
        .GET("/api/references", {
          params: { query: { references: references.join() } },
        })
        .catch(() => ({ data: undefined }));
      if (!data) return;
      const found = new Map(
        data.threads.map((thread) => [thread.reference, thread]),
      );
      for (const reference of references)
        cache.setQueryData(
          referencedThreadKey(reference),
          found.get(reference) ?? null,
        );
    }),
  );
  return (
    <HydrationBoundary state={dehydrate(cache)}>{children}</HydrationBoundary>
  );
}
