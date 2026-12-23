"use client";

import { useQuery } from "@tanstack/react-query";
import { MultiFileDiff } from "@pierre/diffs/react";
import { ChevronDown, Trash2 } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { useState } from "react";
import { toast } from "sonner";

import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { FromNowHoverCard } from "@/components/from-now-card";
import { deleteRevision } from "@/components/issues/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { UserName } from "@/components/users/user-link";
import { apiClient, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/v1";

type Revision = components["schemas"]["ContentRevisionDTO"];
type LastEdit = components["schemas"]["LastEditDTO"];

const diffOptions = {
  theme: { light: "pierre-light", dark: "pierre-dark" },
  diffStyle: "unified",
  disableFileHeader: true,
  hunkSeparators: "simple",
  overflow: "wrap",
} as const;

/** "edited" on a description, comment or review whose text has changed, opening the list of its versions; nothing on one that never did. */
export function EditHistory({
  username,
  repo,
  targetType,
  targetId,
  lastEdit,
}: {
  username: string;
  repo: string;
  targetType: components["schemas"]["HistoryTarget"];
  targetId: string;
  lastEdit: LastEdit | null;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const history = useQuery({
    // a new edit is a new history
    queryKey: ["revisions", targetType, targetId, lastEdit?.editedAt],
    enabled: open,
    queryFn: () =>
      unwrap(
        apiClient.GET(
          "/api/repositories/{username}/{repo}/revisions/{targetType}/{targetId}",
          { params: { path: { username, repo, targetType, targetId } } },
        ),
      ),
  });

  if (!lastEdit) return null;
  const revisions = history.data?.revisions ?? [];
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-0.5 rounded-sm hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            edited
            <ChevronDown className="size-3" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-80 w-96 max-w-[90vw]"
        >
          <DropdownMenuLabel>
            {history.data
              ? `Edited ${revisions.length - 1} ${revisions.length === 2 ? "time" : "times"}`
              : "Edit history"}
          </DropdownMenuLabel>
          {history.isPending && (
            <div className="flex flex-col gap-2 px-2 py-1.5">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-full" />
            </div>
          )}
          {history.isError && (
            <p className="px-2 py-1.5 text-sm text-destructive">
              Could not load the history.
            </p>
          )}
          {revisions.map((revision, index) => (
            <DropdownMenuItem
              key={revision.id ?? "current"}
              onSelect={() => setSelected(index)}
            >
              <span className="min-w-0 flex-1 truncate">
                <RevisionSummary
                  revision={revision}
                  original={index === revisions.length - 1}
                />
              </span>
              {revision.deletedAt && (
                <span className="text-xs text-muted-foreground">deleted</span>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={selected !== null}
        onOpenChange={(shown) => {
          if (!shown) setSelected(null);
        }}
      >
        {selected !== null && revisions[selected] && (
          <RevisionDialog
            username={username}
            repo={repo}
            revision={revisions[selected]}
            previous={revisions[selected + 1]}
            onDeleted={() => {
              setSelected(null);
              void history.refetch();
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function RevisionSummary({
  revision,
  original,
}: {
  revision: Revision;
  original: boolean;
}) {
  return (
    <>
      <span className="font-medium">
        {revision.editorUsername ? (
          <UserName username={revision.editorUsername} />
        ) : (
          "Someone"
        )}
      </span>{" "}
      {original ? "created" : "edited"}{" "}
      <FromNowHoverCard date={revision.editedAt} />
    </>
  );
}

/** One version against the one before it. The original, or a version whose predecessor was deleted, has nothing to compare with and reads as all new. */
function RevisionDialog({
  username,
  repo,
  revision,
  previous,
  onDeleted,
}: {
  username: string;
  repo: string;
  revision: Revision;
  previous: Revision | undefined;
  onDeleted: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const remove = useAction(deleteRevision, {
    onSuccess: () => {
      toast.success("Revision deleted.");
      onDeleted();
    },
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not delete this revision."),
  });
  const { id } = revision;

  return (
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>{previous ? "Edit" : "Original text"}</DialogTitle>
        <DialogDescription>
          <RevisionSummary revision={revision} original={!previous} />
        </DialogDescription>
      </DialogHeader>
      {revision.body === null ? (
        <p className="text-sm text-muted-foreground">
          {revision.deletedByUsername ? (
            <UserName username={revision.deletedByUsername} />
          ) : (
            "Someone"
          )}{" "}
          deleted this revision
          {revision.deletedAt && (
            <>
              {" "}
              <FromNowHoverCard date={revision.deletedAt} />
            </>
          )}
          .
        </p>
      ) : (
        <>
          {previous?.deletedAt && (
            <p className="text-sm text-muted-foreground">
              The revision before this one was deleted, so all of the text shows
              as added.
            </p>
          )}
          <div className="max-h-[60vh] overflow-auto rounded-md border">
            <DiffsProvider>
              <MultiFileDiff
                oldFile={{ name: "text.md", contents: previous?.body ?? "" }}
                newFile={{ name: "text.md", contents: revision.body }}
                options={diffOptions}
              />
            </DiffsProvider>
          </div>
        </>
      )}
      {id !== null && revision.viewerCanDelete && (
        <DialogFooter>
          {confirming && (
            <p className="mr-auto self-center text-sm text-muted-foreground">
              Its text is removed for everyone and cannot be brought back.
            </p>
          )}
          <Button
            variant="destructive"
            size="sm"
            disabled={remove.isExecuting}
            onClick={() =>
              confirming
                ? remove.execute({ username, repo, revisionId: id })
                : setConfirming(true)
            }
          >
            {remove.isExecuting ? <Spinner /> : <Trash2 />}
            {confirming ? "Delete for good" : "Delete revision"}
          </Button>
        </DialogFooter>
      )}
    </DialogContent>
  );
}
