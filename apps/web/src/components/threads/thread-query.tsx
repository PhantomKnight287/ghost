"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  use,
  useOptimistic,
  useTransition,
} from "react";

import { type ThreadKind, threadListHref } from "@/lib/thread-search";

type ThreadList = { username: string; repo: string; kind: ThreadKind };

const ThreadQueryContext = createContext<
  | (ThreadList & {
      query: string;
      isPending: boolean;
      show: (query: string) => void;
    })
  | null
>(null);

/** Holds a list's query for its search box and its menus alike. A new one shows at once, so whatever is chosen before the list arrives builds on it. */
export function ThreadQueryProvider({
  query,
  children,
  ...list
}: ThreadList & { query: string; children: ReactNode }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [current, setCurrent] = useOptimistic(query);

  return (
    <ThreadQueryContext
      value={{
        ...list,
        query: current,
        isPending,
        show: (next) =>
          startTransition(() => {
            setCurrent(next);
            router.push(threadListHref(list, list.kind, next), {
              scroll: false,
            });
          }),
      }}
    >
      {children}
    </ThreadQueryContext>
  );
}

export function useThreadQuery() {
  const list = use(ThreadQueryContext);
  if (!list)
    throw new Error("useThreadQuery needs a ThreadQueryProvider above it");
  return list;
}
