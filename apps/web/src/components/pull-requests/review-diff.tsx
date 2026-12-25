"use client";

import { ChevronRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useState,
} from "react";
import { toast } from "sonner";

import {
  byPath,
  createViewedQueue,
  nextViewedState,
  selectionOf,
  viewedToggleFailed,
} from "@/components/diffs/diff-state";
import { DiffWorkspace } from "@/components/diffs/diff-workspace";
import { MarkdownEditor } from "@/components/markdown-editor/markdown-editor";
import {
  addPendingComment,
  discardPendingReview,
  markFileViewed,
  submitReview,
  unmarkFileViewed,
} from "@/components/pull-requests/actions";
import { CheckAnnotation } from "@/components/pull-requests/check-annotation";
import {
  DiffInset,
  InlineReviewThread,
  ThreadCard,
} from "@/components/pull-requests/review";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import type { components } from "@/lib/api/v1";
import { readTextBlob } from "@/lib/pull-requests/text-blob";
import type {
  CountedDiffFile,
  FileContentsLoader,
  LineAnnotations,
  LineCommentHandler,
} from "@/types/diffs";
import type {
  FileViewedState,
  PullRequestFile,
  PullRequestReview,
  ReviewComment,
  ReviewThread,
} from "@/types/pull-request";

import { ReviewPopover } from "./review-popover";

type Verdict = NonNullable<PullRequestReview["state"]>;
type LineTarget = Omit<ReviewComment, "body">;
type LineAnchor = Pick<LineTarget, "path" | "side" | "line">;
type ThreadLine = components["schemas"]["ThreadLineDTO"];
/** A commit's own files are not marked as viewed, so they come without the state and the blobs marking needs. */
type ReviewedFile = CountedDiffFile &
  Partial<Pick<PullRequestFile, "viewerViewedState" | "blobs">>;
type Viewing = {
  username: string;
  repo: string;
  number: number;
  viewer: string | null;
  canModerate: boolean;
};

/** A pull request's diff, or one commit's, with the threads that sit on its lines, the viewer's pending comments, and the form that submits them as one review. */
export function ReviewDiff({
  from,
  to,
  commit,
  patchUrl,
  files,
  reviews,
  pending,
  lines,
  open,
  isAuthor,
  blobUrl,
  baseBlobUrl,
  headers,
  checkAnnotations = [],
  ignoreWhitespace,
  ...viewing
}: Viewing & {
  /** Left out where the diff cannot leave whitespace out. */
  ignoreWhitespace?: boolean;
  /** Check run annotations on the head, placed under their last line on the new side when the diff shows it. */
  checkAnnotations?: ComponentProps<typeof CheckAnnotation>[];
  /** Null for a commit with no parent to compare with, which takes no comments. */
  from: string | null;
  to: string;
  /** Set when the diff is that of one commit of the request, which comments then name. */
  commit?: string;
  /** Blob endpoint of the head repository, which a suggestion is prefilled from; null once that repository is gone. */
  blobUrl: string | null;
  /** Blob endpoint of the repository holding `from`, which the unchanged lines before the diff are read from. */
  baseBlobUrl: string;
  patchUrl: string;
  files: ReviewedFile[];
  /** Shown in each file's header, keyed by path. */
  headers?: Record<string, ReactNode>;
  /** Submitted reviews. */
  reviews: PullRequestReview[];
  /** Where the threads this diff shows sit on it; null when that is unknown for the range shown, which places no thread at all. */
  lines: ThreadLine[] | null;
  /** The viewer's unsubmitted review. */
  pending: PullRequestReview | null;
  /** A closed request still takes comments, but no verdict and no suggestion. */
  open: boolean;
  isAuthor: boolean;
}) {
  const [target, setTarget] = useState<LineTarget | null>(null);
  // held here, not in the popover, so a draft survives closing it
  const [summary, setSummary] = useState("");
  const [verdict, setVerdict] = useState<Verdict>("commented");
  const { viewed, toggleViewed } = useViewed(viewing, files);
  const [reviewOpen, setReviewOpen] = useState(false);
  const signedIn = viewing.viewer !== null;
  const canModerateThreads = viewing.canModerate || isAuthor;

  const loadContents = useCallback<FileContentsLoader>(
    async (path) => {
      if (!blobUrl || !from) return null;
      const [oldContents, newContents] = await Promise.all([
        readTextBlob(baseBlobUrl, path, from),
        readTextBlob(blobUrl, path, to),
      ]);
      return oldContents === null || newContents === null
        ? null
        : { oldContents, newContents };
    },
    [baseBlobUrl, blobUrl, from, to],
  );

  const onLineComment = useCallback<LineCommentHandler>(
    (path, range) => {
      const startSide = range.side ?? "additions";
      const side = range.endSide ?? startSide;
      // A drag upwards arrives end first.
      const [startLine, line] =
        startSide === side && range.start > range.end
          ? [range.end, range.start]
          : [range.start, range.end];
      setTarget({
        path,
        side,
        line,
        ...((startLine !== line || startSide !== side) && {
          startSide,
          startLine,
        }),
        ...(commit && { onCommit: commit }),
      });
    },
    [commit],
  );

  const annotations = byPath<LineAnnotations>();
  const annotate = (at: LineAnchor, node: ReactNode) => {
    annotations[at.path] ??= [];
    annotations[at.path].push({
      side: at.side,
      lineNumber: at.line,
      metadata: node,
    });
  };
  for (const { annotation, run } of checkAnnotations)
    annotate(
      { path: annotation.path, side: "additions", line: annotation.endLine },
      <CheckAnnotation annotation={annotation} run={run} />,
    );
  const lineOf = new Map(lines?.map((line) => [line.id, line]));
  const unplaced: { thread: ReviewThread; isPending: boolean }[] = [];
  for (const review of [...reviews, ...(pending ? [pending] : [])]) {
    const isPending = review === pending;
    for (const thread of review.comments) {
      const at = lineOf.get(thread.id);
      if (!at) {
        // One commit's page answers only for the threads left on that commit.
        if (!commit || thread.commitSha === commit)
          unplaced.push({ thread, isPending });
        continue;
      }
      annotate(
        { path: thread.path, side: thread.side, line: at.line },
        <InlineReviewThread
          {...viewing}
          thread={thread}
          canResolve={canModerateThreads}
          pending={isPending}
          canApply={open && canModerateThreads && !isPending && !at.fileChanged}
        />,
      );
    }
  }
  if (target) {
    annotate(
      target,
      <LineCommentForm
        {...viewing}
        target={target}
        open={open}
        hasPending={pending !== null}
        readFile={
          blobUrl && open ? () => readTextBlob(blobUrl, target.path, to) : null
        }
        onDone={() => setTarget(null)}
      />,
    );
  }

  const pendingCount = pending?.comments.length ?? 0;

  return (
    <DiffWorkspace
      patchUrl={patchUrl}
      files={files}
      viewed={viewed}
      onToggleViewed={signedIn && !commit ? toggleViewed : undefined}
      annotations={annotations}
      headers={headers}
      onLineComment={signedIn && from ? onLineComment : undefined}
      selected={selectionOf(target)}
      loadContents={blobUrl && from ? loadContents : undefined}
      ignoreWhitespace={ignoreWhitespace}
      empty={
        commit
          ? "This commit has no textual changes."
          : "This branch changes nothing against the base."
      }
      actions={
        signedIn &&
        (open || pendingCount > 0) && (
          <ReviewPopover
            open={reviewOpen}
            onOpenChange={setReviewOpen}
            pendingCount={pendingCount}
          >
            <SubmitReviewForm
              {...viewing}
              pendingCount={pendingCount}
              canJudge={open && !isAuthor}
              summary={summary}
              onSummary={setSummary}
              verdict={verdict}
              onVerdict={setVerdict}
              onDone={() => setReviewOpen(false)}
            />
          </ReviewPopover>
        )
      }
      notice={
        !lines ? (
          <p
            role="status"
            className="rounded-lg border px-4 py-2.5 text-sm text-muted-foreground"
          >
            Review comments could not be placed on this diff. Reload the page to
            see them.
          </p>
        ) : (
          unplaced.length > 0 && (
            <UnplacedThreads
              {...viewing}
              canResolve={canModerateThreads}
              threads={unplaced}
            />
          )
        )
      }
    />
  );
}

/** Threads whose lines this diff no longer shows, folded so they do not push the diff down. */
function UnplacedThreads({
  threads,
  ...viewing
}: Viewing & {
  canResolve: boolean;
  threads: { thread: ReviewThread; isPending: boolean }[];
}) {
  return (
    <details className="group rounded-lg border">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
        {threads.length} outdated comment{threads.length === 1 ? "" : "s"}
      </summary>
      <div className="flex flex-col gap-3 border-t p-4">
        {threads.map(({ thread, isPending }) => (
          <ThreadCard
            key={thread.id}
            {...viewing}
            thread={thread}
            outdated
            pending={isPending}
          />
        ))}
      </div>
    </details>
  );
}

/** Each file's viewed state, flipped at once and put back to what the server last confirmed if it refuses. A commit's files have none. */
function useViewed({ username, repo, number }: Viewing, files: ReviewedFile[]) {
  const [initial] = useState(() =>
    files.map(
      (file) => [file.path, file.viewerViewedState ?? "UNVIEWED"] as const,
    ),
  );
  const [send] = useState(() => createViewedQueue(new Map(initial)));
  const [viewed, setViewed] = useState<Record<string, FileViewedState>>(() =>
    Object.fromEntries(initial),
  );

  async function toggleViewed(path: string) {
    const after = nextViewedState(viewed[path]);
    setViewed((state) => ({ ...state, [path]: after }));
    const target = { username, repo, number, path };
    const { failed, restore } = await send(path, after, () =>
      viewedToggleFailed(
        after === "VIEWED"
          ? markFileViewed({
              ...target,
              blobs: files.find((file) => file.path === path)!.blobs!,
            })
          : unmarkFileViewed(target),
      ),
    );
    if (!failed) return;
    if (restore) setViewed((state) => ({ ...state, [path]: restore }));
    toast.error("Could not update viewed state.");
  }

  return { viewed, toggleViewed };
}

function LineCommentForm({
  username,
  repo,
  number,
  target,
  open,
  hasPending,
  readFile,
  onDone,
}: Viewing & {
  target: LineTarget;
  /** A closed request takes comments one at a time, with no review to gather them in. */
  open: boolean;
  hasPending: boolean;
  /** Reads the file at the head, for prefilling a suggestion with the lines it replaces. */
  readFile: (() => Promise<string | null>) | null;
  onDone: () => void;
}) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const callbacks = {
    onSuccess: () => {
      onDone();
      router.refresh();
    },
    onError: ({ error }: { error: { serverError?: string } }) =>
      toast.error(error.serverError ?? "Could not save this comment."),
  };
  const single = useAction(submitReview, callbacks);
  const add = useAction(addPendingComment, callbacks);
  const busy = single.isExecuting || add.isExecuting;
  const comment = { ...target, body };
  const first = target.startLine ?? target.line;
  const suggestable =
    readFile !== null &&
    target.side === "additions" &&
    (target.startSide ?? target.side) === "additions";

  // Starts from the lines being replaced, so the reviewer edits them rather than retyping; an empty block still works if the file cannot be read.
  async function suggest() {
    const content = readFile ? await readFile() : null;
    const lines =
      content
        ?.split(/\r?\n/)
        .slice(first - 1, target.line)
        .join("\n") ?? "";
    setBody(`${body}${body ? "\n" : ""}\`\`\`suggestion\n${lines}\n\`\`\`\n`);
  }

  return (
    <DiffInset>
      <form
        className="flex flex-col gap-2 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          add.execute({ username, repo, number, comment });
        }}
      >
        {target.startLine && (
          <p className="text-xs text-muted-foreground">
            Commenting on lines {first}–{target.line}
          </p>
        )}
        <MarkdownEditor
          value={body}
          onChange={setBody}
          repository={{ username, repo }}
          rows={3}
          placeholder="Leave a comment"
          autoFocus
          disabled={busy}
        />
        <div className="flex flex-wrap justify-end gap-2">
          {suggestable && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={busy}
              onClick={suggest}
            >
              Suggest a change
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>
            Cancel
          </Button>
          {(!hasPending || !open) && (
            <Button
              type="button"
              variant={open ? "outline" : "default"}
              size="sm"
              disabled={busy || !body.trim()}
              // a button outside submit skips the form's validation, which holds back text with uploads still in it
              onClick={(event) =>
                event.currentTarget.form?.reportValidity() &&
                single.execute({
                  username,
                  repo,
                  number,
                  state: "commented",
                  comments: [comment],
                })
              }
            >
              Add single comment
            </Button>
          )}
          {open && (
            <Button type="submit" size="sm" disabled={busy || !body.trim()}>
              {busy && <Spinner />}
              {hasPending ? "Add review comment" : "Start a review"}
            </Button>
          )}
        </div>
      </form>
    </DiffInset>
  );
}

function SubmitReviewForm({
  username,
  repo,
  number,
  pendingCount,
  canJudge,
  summary,
  onSummary,
  verdict,
  onVerdict,
  onDone,
}: Viewing & {
  /** Called once the review is submitted or discarded, to close the popover. */
  onDone: () => void;
  pendingCount: number;
  /** Only an open request takes a verdict, and never from its author. */
  canJudge: boolean;
  summary: string;
  onSummary: (summary: string) => void;
  verdict: Verdict;
  onVerdict: (verdict: Verdict) => void;
}) {
  const router = useRouter();

  const submit = useAction(submitReview, {
    onSuccess: () => {
      onSummary("");
      onVerdict("commented");
      onDone();
      toast.success("Review submitted.");
      router.refresh();
    },
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not submit this review."),
  });

  const discard = useAction(discardPendingReview, {
    onSuccess: () => {
      onDone();
      router.refresh();
    },
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not discard this review."),
  });

  return (
    <form
      className="flex flex-col gap-3 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit.execute({
          username,
          repo,
          number,
          state: verdict,
          body: summary,
        });
      }}
    >
      <MarkdownEditor
        value={summary}
        onChange={onSummary}
        repository={{ username, repo }}
        rows={3}
        placeholder="Summarize your review"
        disabled={submit.isExecuting}
      />
      <RadioGroup
        value={verdict}
        onValueChange={(value) => onVerdict(value as Verdict)}
        className="flex flex-wrap gap-4"
      >
        {(
          [
            ["commented", "Comment"],
            ["approved", "Approve"],
            ["changes_requested", "Request changes"],
          ] as const
        )
          .filter(([value]) => canJudge || value === "commented")
          .map(([value, label]) => (
            <Field key={value} orientation="horizontal" className="w-auto">
              <RadioGroupItem value={value} id={`review-${value}`} />
              <FieldLabel htmlFor={`review-${value}`} className="font-normal">
                {label}
              </FieldLabel>
            </Field>
          ))}
      </RadioGroup>
      <div className="flex flex-wrap justify-end gap-2">
        {pendingCount > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={discard.isExecuting || submit.isExecuting}
            onClick={() => discard.execute({ username, repo, number })}
          >
            {discard.isExecuting && <Spinner />}
            Discard review
          </Button>
        )}
        <Button
          type="submit"
          size="sm"
          disabled={
            submit.isExecuting ||
            (verdict === "commented" && !summary.trim() && pendingCount === 0)
          }
        >
          {submit.isExecuting && <Spinner />}
          Submit review
          {pendingCount > 0 &&
            ` (${pendingCount} comment${pendingCount === 1 ? "" : "s"})`}
        </Button>
      </div>
    </form>
  );
}
