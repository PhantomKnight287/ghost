"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";

import { type ThreadKind, threadListHref } from "@/lib/thread-search";

/** The list's query and how to change it. The new query shows at once, so a second choice made before the list arrives builds on the first. */
export function useThreadQuery({
  username,
  repo,
  kind,
  query,
}: {
  username: string;
  repo: string;
  kind: ThreadKind;
  query: string;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [current, setCurrent] = useOptimistic(query);

  return {
    query: current,
    isPending,
    show: (next: string) =>
      startTransition(() => {
        setCurrent(next);
        router.push(threadListHref({ username, repo }, kind, next), {
          scroll: false,
        });
      }),
  };
}
