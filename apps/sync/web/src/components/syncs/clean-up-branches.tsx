import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type Sync } from "@/lib/api.ts";
import { Button } from "../ui/button.tsx";
import { Panel } from "../ui/panel.tsx";

/** Deletes the branches left behind by fork pull requests that have closed; the log lists each one. */
export function CleanUpBranches({ sync }: { sync: Sync }) {
  const queryClient = useQueryClient();
  const cleanUp = useMutation({
    mutationFn: () => api(`/api/syncs/${sync.id}/cleanup`, { method: "POST" }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["activity", sync.id] }),
  });
  const stopped = sync.status === "paused" || sync.status === "disconnected";

  return (
    <Panel as="section">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">Clean up fork branches</h2>
          <p className="text-[13px] text-zinc-500 dark:text-zinc-400">
            Deletes <code className="font-mono">github-pr/*</code> on Ghost and{" "}
            <code className="font-mono">ghost-pr/*</code> on GitHub once their
            pull requests have closed. A branch someone else pushed to is kept,
            and reopening the original brings its branch back.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={cleanUp.isPending || stopped}
          onClick={() => cleanUp.mutate()}
        >
          {cleanUp.isPending ? "Queuing…" : "Clean up"}
        </Button>
      </div>
      {cleanUp.isSuccess && (
        <p
          role="status"
          className="px-5 pb-4 text-[13px] text-zinc-500 dark:text-zinc-400"
        >
          Queued. The activity log lists each branch as it goes.
        </p>
      )}
      {cleanUp.error && (
        <p className="px-5 pb-4 text-[13px] text-red-600 dark:text-red-400">
          {cleanUp.error.message}
        </p>
      )}
    </Panel>
  );
}
