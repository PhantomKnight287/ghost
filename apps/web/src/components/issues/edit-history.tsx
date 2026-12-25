"use client";

import { File, MultiFileDiff } from "@pierre/diffs/react";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { useAction } from "next-safe-action/hooks";
import { useState } from "react";
import { toast } from "sonner";

import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { FromNowHoverCard } from "@/components/from-now-card";
import { deleteRevision } from "@/components/issues/actions";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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

const textOptions = {
  theme: { light: "pierre-light", dark: "pierre-dark" },
  disableFileHeader: true,
  overflow: "wrap",
} as const;
const diffOptions = {
  ...textOptions,
  diffStyle: "unified",
  hunkSeparators: "simple",
} as const;

/** Ends in a newline, so prose is not marked "No newline at end of file". */
const asFile = (body: string) => ({
  name: "text.md",
  contents: body === "" || body.endsWith("\n") ? body : `${body}\n`,
});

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
  lastEdit: components["schemas"]["LastEditDTO"] | null;
}) {
  const [open, setOpen] = useState(false);
  // The version by when it was written, which nothing changes: another edit moves its place in the list, and gives the current text an id.
  const [selected, setSelected] = useState<string | null>(null);
  const queryClient = useQueryClient();
  // a new edit is a new history
  const queryKey = ["revisions", targetType, targetId, lastEdit?.editedAt];
  const history = useQuery({
    queryKey,
    // an open version keeps its history while the page learns of a newer edit
    enabled: open || selected !== null,
    placeholderData: keepPreviousData,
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
  const edits = revisions.length - 1;
  const index = revisions.findIndex(({ editedAt }) => editedAt === selected);
  return (
    <>
      <span aria-hidden>·</span>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="-mx-1.5 px-1.5 text-[length:inherit] font-normal"
          >
            edited
            <ChevronDown data-icon="inline-end" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={16}
          className="max-h-80 w-80 max-w-[calc(100vw-2rem)]"
        >
          <DropdownMenuLabel>
            {history.data
              ? `Edited ${edits} ${edits === 1 ? "time" : "times"}`
              : "Edit history"}
          </DropdownMenuLabel>
          {history.isPending &&
            [0, 1].map((row) => (
              <div
                key={row}
                className="flex h-7 items-center justify-between px-1.5"
              >
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
              </div>
            ))}
          {history.isError && (
            <div className="flex items-center justify-between gap-2 px-1.5 py-1 text-sm">
              <span className="text-muted-foreground">
                The history did not load.
              </span>
              <DropdownMenuItem
                className="font-medium"
                onSelect={(event) => {
                  // stays open to show what the retry brings
                  event.preventDefault();
                  void history.refetch();
                }}
              >
                {history.isFetching && <Spinner />}
                Try again
              </DropdownMenuItem>
            </div>
          )}
          {revisions.map((revision, index) => (
            <DropdownMenuItem
              key={revision.id ?? "current"}
              onSelect={() => setSelected(revision.editedAt)}
            >
              <span className="min-w-0 truncate font-medium">
                <Editor
                  username={revision.editorUsername}
                  name={revision.editorName}
                />
              </span>
              <span className="shrink-0 text-muted-foreground">
                {index === edits
                  ? "Original"
                  : index === 0
                    ? "Current"
                    : `Edit ${edits - index}`}
                {revision.deletedAt && ", deleted"}
              </span>
              <time
                dateTime={revision.editedAt}
                className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums"
              >
                {new Date(revision.editedAt).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={index !== -1}
        onOpenChange={(shown) => {
          if (!shown) setSelected(null);
        }}
      >
        {index !== -1 && (
          <RevisionDialog
            username={username}
            repo={repo}
            revisions={revisions}
            index={index}
            onIndexChange={(at) => setSelected(revisions[at].editedAt)}
            onDeleted={(id) => {
              // gone from the page at once, whether or not the refresh gets through
              queryClient.setQueryData<typeof history.data>(
                queryKey,
                (data) =>
                  data && {
                    revisions: data.revisions.map((revision) =>
                      revision.id === id
                        ? {
                            ...revision,
                            body: null,
                            deletedAt: new Date().toISOString(),
                            viewerCanDelete: false,
                          }
                        : revision,
                    ),
                  },
              );
              void history.refetch();
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function Editor({
  username,
  name,
}: {
  username: string | null;
  name?: string | null;
}) {
  return username ? <UserName username={username} name={name} /> : "Someone";
}

/** One version against the one before it, with the way to its neighbours. The original, and a version whose predecessor was deleted, have nothing to compare with and read as plain text. */
function RevisionDialog({
  username,
  repo,
  revisions,
  index,
  onIndexChange,
  onDeleted,
}: {
  username: string;
  repo: string;
  /** Newest first, ending with the original. */
  revisions: Revision[];
  index: number;
  onIndexChange: (index: number) => void;
  onDeleted: (id: string) => void;
}) {
  const revision = revisions[index];
  const previous: Revision | undefined = revisions[index + 1];
  const edits = revisions.length - 1;

  return (
    <DialogContent
      className="sm:max-w-3xl"
      onOpenAutoFocus={(event) => {
        // the dialog itself, or the first button to take focus would be the one that deletes
        event.preventDefault();
        (event.currentTarget as HTMLElement).focus();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {previous ? `Edit ${edits - index} of ${edits}` : "Original text"}
        </DialogTitle>
        <DialogDescription>
          <span className="font-medium text-foreground">
            <Editor
              username={revision.editorUsername}
              name={revision.editorName}
            />
          </span>{" "}
          {previous ? "edited" : "wrote this"}{" "}
          <FromNowHoverCard date={revision.editedAt} />
          {revision.body !== null &&
            previous?.deletedAt &&
            ". The version before it was deleted, so there is nothing to compare it with."}
        </DialogDescription>
      </DialogHeader>
      {/* one height for every version, so stepping through them keeps the buttons still; the background is the pierre themes' own, so a short text fills its box */}
      <div className="h-[min(24rem,55vh)] overflow-auto rounded-md border bg-white dark:bg-[#0a0a0a]">
        {revision.body === null ? (
          <p className="grid h-full place-items-center p-4 text-center text-muted-foreground">
            <span>
              {revision.deletedByUsername ? (
                <>
                  <Editor
                    username={revision.deletedByUsername}
                    name={revision.deletedByName}
                  />{" "}
                  deleted this version
                </>
              ) : (
                "This version was deleted"
              )}
              {revision.deletedAt && (
                <>
                  {" "}
                  <FromNowHoverCard date={revision.deletedAt} />
                </>
              )}
              .
            </span>
          </p>
        ) : revision.body === "" && !previous?.body ? (
          <p className="grid h-full place-items-center p-4 text-muted-foreground">
            This version was empty.
          </p>
        ) : (
          <DiffsProvider>
            {typeof previous?.body === "string" ? (
              <MultiFileDiff
                oldFile={asFile(previous.body)}
                newFile={asFile(revision.body)}
                options={diffOptions}
              />
            ) : (
              <File
                file={{ name: "text.md", contents: revision.body.trimEnd() }}
                options={textOptions}
              />
            )}
          </DiffsProvider>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={index === edits}
          onClick={() => onIndexChange(index + 1)}
        >
          <ChevronLeft data-icon="inline-start" />
          Older
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={index === 0}
          onClick={() => onIndexChange(index - 1)}
        >
          Newer
          <ChevronRight data-icon="inline-end" />
        </Button>
        {revision.id !== null && revision.viewerCanDelete && (
          <DeleteRevision
            key={revision.id}
            username={username}
            repo={repo}
            revisionId={revision.id}
            onDeleted={onDeleted}
          />
        )}
      </div>
    </DialogContent>
  );
}

function DeleteRevision({
  username,
  repo,
  revisionId,
  onDeleted,
}: {
  username: string;
  repo: string;
  revisionId: string;
  onDeleted: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const remove = useAction(deleteRevision, {
    onSuccess: () => {
      toast.success("Version deleted.");
      onDeleted(revisionId);
    },
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not delete this version."),
  });

  return (
    <AlertDialog open={confirming} onOpenChange={setConfirming}>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" size="sm" className="ml-auto">
          <Trash2 data-icon="inline-start" />
          Delete<span className="max-sm:sr-only"> version</span>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this version?</AlertDialogTitle>
          <AlertDialogDescription>
            Its text is removed from the history for everyone and cannot be
            brought back. Webhooks that already received it keep their copy, so
            replace a leaked secret as well.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isExecuting}>
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isExecuting}
            onClick={(event) => {
              // stays open until the delete lands, so a failure is not mistaken for success
              event.preventDefault();
              remove.execute({ username, repo, revisionId });
            }}
          >
            {remove.isExecuting && <Spinner />}
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
