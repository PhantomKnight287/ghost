"use client";

import { ChevronDown, ChevronRight, ListTreeIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";

import {
  addPendingComment,
  discardPendingReview,
  markFileViewed,
  submitReview,
  unmarkFileViewed,
} from "@/components/pull-requests/actions";
import { CheckAnnotation } from "@/components/pull-requests/check-annotation";
import { DiffView } from "@/components/pull-requests/diff-view";
import {
  DiffInset,
  InlineReviewThread,
} from "@/components/pull-requests/review";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { MarkdownEditor } from "@/components/markdown-editor/markdown-editor";
import { SideDrawer } from "@/components/side-drawer";
import { useMediaQuery } from "@/hooks/use-media-query";
import { readTextBlob } from "@/lib/pull-requests/text-blob";
import type {
  FileContentsLoader,
  LineAnnotations,
  LineCommentHandler,
} from "@/types/diffs";
import type {
  FileViewedState,
  PullRequestFile,
  PullRequestReview,
  ReviewComment,
} from "@/types/pull-request";

import { FileTree } from "./file-tree";
import { type DiffStyle, ReviewBar } from "./review-bar";
import {
  byPath,
  createViewedQueue,
  isFilterShortcut,
  selectionOf,
  isTypingTarget,
  nextViewedState,
  readDiffStyle,
  topmostFile,
  viewedToggleFailed,
} from "./review-state";

type Verdict = NonNullable<PullRequestReview["state"]>;
type LineTarget = Omit<ReviewComment, "body">;
type LineAnchor = Pick<LineTarget, "path" | "side" | "line">;
type Viewing = {
  username: string;
  repo: string;
  number: number;
  viewer: string | null;
  canModerate: boolean;
};

/** The diff with the threads on the head it shows, the viewer's pending comments, and the form that submits them as one review. */
export function ReviewDiff({
  from,
  to,
  patchUrl,
  files,
  reviews,
  pending,
  outdatedThreads,
  canReview,
  isAuthor,
  blobUrl,
  baseBlobUrl,
  headers,
  checkAnnotations,
  ignoreWhitespace,
  ...viewing
}: Viewing & {
  ignoreWhitespace: boolean;
  /** Check run annotations on the head, placed under their last line on the new side when the diff shows it. */
  checkAnnotations: ComponentProps<typeof CheckAnnotation>[];
  from: string;
  to: string;
  /** Blob endpoint of the head repository, which a suggestion is prefilled from; null once that repository is gone. */
  blobUrl: string | null;
  /** Blob endpoint of the base repository, which the unchanged lines before the diff are read from. */
  baseBlobUrl: string;
  patchUrl: string;
  files: PullRequestFile[];
  /** Shown in each file's header, keyed by path. */
  headers: Record<string, ReactNode>;
  /** Submitted reviews. Their outdated threads stay in the conversation. */
  reviews: PullRequestReview[];
  /** Ids of the threads a later push has outdated, whose lines this diff no longer shows; null when that is unknown for the range shown, which places no thread at all. */
  outdatedThreads: string[] | null;
  /** The viewer's unsubmitted review. */
  pending: PullRequestReview | null;
  /** Signed in, and the request is still open. */
  canReview: boolean;
  isAuthor: boolean;
}) {
  const [target, setTarget] = useState<LineTarget | null>(null);
  // held here, not in the popover, so a draft survives closing it
  const [summary, setSummary] = useState("");
  const [verdict, setVerdict] = useState<Verdict>("commented");
  const { viewed, toggleViewed } = useViewed(viewing, files);
  // a file folds while viewed unless the reviewer opened or closed it by hand
  const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const toggleViewedAndFold = (path: string) => {
    // marking a file starts it folded again, unmarking opens it
    setFolded((state) => {
      const next = new Map(state);
      next.delete(path);
      return next;
    });
    toggleViewed(path);
  };
  const { diffStyle, setDiffStyle } = useDiffStyle();
  const root = useRef<HTMLDivElement>(null);
  const { current, fileRef, select } = useCurrentFile(files, root);
  const phone = useMediaQuery("(max-width: 767px)");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const filter = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !isFilterShortcut(event) ||
        isTypingTarget(event.target as HTMLElement)
      )
        return;
      event.preventDefault();
      // On a phone the tree lives in the drawer, which focuses its filter as it opens.
      if (phone) setDrawerOpen(true);
      else filter.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phone]);
  const signedIn = viewing.viewer !== null;
  const onToggleViewed = signedIn ? toggleViewedAndFold : undefined;

  const loadContents = useCallback<FileContentsLoader>(
    async (path) => {
      if (!blobUrl) return null;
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

  const onLineComment = useCallback<LineCommentHandler>((path, range) => {
    const startSide = range.side ?? "additions";
    const side = range.endSide ?? startSide;
    // A drag upwards arrives end first.
    const [startLine, line] =
      startSide === side && range.start > range.end
        ? [range.end, range.start]
        : [range.start, range.end];
    setTarget(
      startLine === line && startSide === side
        ? { path, side, line }
        : { path, side, line, startSide, startLine },
    );
  }, []);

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
  const outdated = new Set(outdatedThreads);
  const placed = outdatedThreads
    ? [...reviews, ...(pending ? [pending] : [])]
    : [];
  for (const review of placed) {
    for (const thread of review.comments) {
      if (outdated.has(thread.id)) continue;
      annotate(
        thread,
        <InlineReviewThread
          {...viewing}
          thread={thread}
          canResolve={viewing.canModerate || isAuthor}
          pending={review === pending}
          canApply={
            canReview && (viewing.canModerate || isAuthor) && review !== pending
          }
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
        hasPending={pending !== null}
        readFile={blobUrl ? () => readTextBlob(blobUrl, target.path, to) : null}
        onDone={() => setTarget(null)}
      />,
    );
  }

  const collapsed = byPath<boolean>();
  const headerActions = byPath<ReactNode>();
  for (const { path } of files) {
    collapsed[path] = folded.get(path) ?? viewed[path] === "VIEWED";
    headerActions[path] = (
      <span className="flex items-center gap-3">
        {signedIn && (
          <ViewedToggle
            state={viewed[path]}
            onToggle={() => toggleViewedAndFold(path)}
          />
        )}
        <FoldToggle
          path={path}
          folded={collapsed[path]}
          onToggle={() =>
            setFolded((state) => new Map(state).set(path, !collapsed[path]))
          }
        />
      </span>
    );
  }

  const tree = (
    onSelect: (path: string) => void,
    filterRef?: RefObject<HTMLInputElement | null>,
  ) => (
    <FileTree
      filterRef={filterRef}
      files={files}
      viewed={viewed}
      current={current}
      onToggleViewed={onToggleViewed}
      onSelect={onSelect}
    />
  );
  const pendingCount = pending?.comments.length ?? 0;

  return (
    <div
      ref={root}
      data-full-width
      // the app header is 3.5rem plus its border; the bar sits below it and everything pinned or scrolled to reads these
      style={
        {
          "--header-height": "57px",
          "--bar-height": "48px",
        } as React.CSSProperties
      }
      className="flex flex-col gap-4"
    >
      <ReviewBar
        viewedCount={
          signedIn
            ? files.filter(({ path }) => viewed[path] === "VIEWED").length
            : null
        }
        total={files.length}
        diffStyle={diffStyle}
        onDiffStyle={setDiffStyle}
        ignoreWhitespace={ignoreWhitespace}
        review={
          canReview ? (
            <SubmitReviewForm
              {...viewing}
              pendingCount={pendingCount}
              isAuthor={isAuthor}
              summary={summary}
              onSummary={setSummary}
              verdict={verdict}
              onVerdict={setVerdict}
              onDone={() => setReviewOpen(false)}
            />
          ) : null
        }
        reviewOpen={reviewOpen}
        onReviewOpenChange={setReviewOpen}
        pendingCount={pendingCount}
      />

      <div className="flex items-start gap-4">
        <aside className="sticky top-[calc(var(--header-height)+var(--bar-height)+8px)] hidden max-h-[calc(100dvh-var(--header-height)-var(--bar-height)-16px)] w-72 shrink-0 overflow-y-auto md:block">
          {tree(select, filter)}
        </aside>
        <SideDrawer
          label="Changed files"
          icon={<ListTreeIcon />}
          title="Changed files"
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
        >
          {/* The page cannot scroll under the open drawer, so it closes first. */}
          {tree((path) => {
            setDrawerOpen(false);
            requestAnimationFrame(() => select(path));
          })}
        </SideDrawer>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {!outdatedThreads && (
            <p
              role="status"
              className="rounded-lg border px-4 py-2.5 text-sm text-muted-foreground"
            >
              Review comments could not be placed on this diff. Reload the page
              to see them.
            </p>
          )}
          <DiffView
            from={from}
            to={to}
            patchUrl={patchUrl}
            files={files}
            annotations={annotations}
            headers={headers}
            onLineComment={canReview ? onLineComment : undefined}
            selected={selectionOf(target)}
            loadContents={blobUrl ? loadContents : undefined}
            diffStyle={phone ? "unified" : diffStyle}
            collapsed={collapsed}
            headerActions={headerActions}
            ignoreWhitespace={ignoreWhitespace}
            fileRef={fileRef}
          />
        </div>
      </div>
    </div>
  );
}

/** Each file's viewed state, flipped at once and put back to what the server last confirmed if it refuses. */
function useViewed(
  { username, repo, number }: Viewing,
  files: PullRequestFile[],
) {
  const [initial] = useState(() =>
    files.map((file) => [file.path, file.viewerViewedState] as const),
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
              blobs: files.find((file) => file.path === path)!.blobs,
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

const DIFF_STYLE_KEY = "ghost:diff-style";

/** Split or unified, kept in this browser; the server render and hydration use split. */
function useDiffStyle() {
  const diffStyle = useSyncExternalStore(
    (notify) => {
      window.addEventListener("storage", notify);
      return () => window.removeEventListener("storage", notify);
    },
    () => readDiffStyle(localStorage.getItem(DIFF_STYLE_KEY)),
    (): DiffStyle => "split",
  );
  const setDiffStyle = (style: DiffStyle) => {
    localStorage.setItem(DIFF_STYLE_KEY, style);
    // The storage event only reaches other tabs, so this one is told by hand.
    window.dispatchEvent(new StorageEvent("storage", { key: DIFF_STYLE_KEY }));
  };
  return { diffStyle, setDiffStyle };
}

/** The file under the review bar, which the tree marks, and the way to scroll another into view. */
function useCurrentFile(
  files: PullRequestFile[],
  root: RefObject<HTMLElement | null>,
) {
  const elements = useRef(new Map<string, HTMLElement>());
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const style = getComputedStyle(root.current!);
    const pinned =
      parseFloat(style.getPropertyValue("--header-height")) +
      parseFloat(style.getPropertyValue("--bar-height"));
    // The band just under the sticky bar: a file counts while any of it is there. Each callback reports only the files that crossed its edge, so the band is kept across them.
    const band = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries)
          if (isIntersecting) band.add(target);
          else band.delete(target);
        const path = topmostFile(
          band,
          elements.current,
          (element) => element.getBoundingClientRect().top,
        );
        if (path !== undefined) setCurrent(path);
      },
      { rootMargin: `-${pinned}px 0px -70% 0px` },
    );
    for (const element of elements.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [files, root]);

  const fileRef = useCallback(
    (path: string) => (element: HTMLElement | null) => {
      if (element) {
        element.style.scrollMarginTop =
          "calc(var(--header-height) + var(--bar-height) + 8px)";
        elements.current.set(path, element);
      } else elements.current.delete(path);
    },
    [],
  );
  const select = (path: string) =>
    elements.current.get(path)?.scrollIntoView({ block: "start" });

  return { current, fileRef, select };
}

function FoldToggle({
  path,
  folded,
  onToggle,
}: {
  path: string;
  folded: boolean;
  onToggle: () => void;
}) {
  const Icon = folded ? ChevronRight : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-expanded={!folded}
      aria-label={`${folded ? "Expand" : "Collapse"} ${path}`}
      onClick={onToggle}
    >
      <Icon />
    </Button>
  );
}

function ViewedToggle({
  state,
  onToggle,
}: {
  state: FileViewedState;
  onToggle: () => void;
}) {
  return (
    <span className="flex items-center gap-2 font-sans text-sm">
      {state === "DISMISSED" && (
        <span className="text-muted-foreground">Changed since last view</span>
      )}
      <label className="flex cursor-pointer items-center gap-1.5">
        <Checkbox checked={state === "VIEWED"} onCheckedChange={onToggle} />
        Viewed
      </label>
    </span>
  );
}

function LineCommentForm({
  username,
  repo,
  number,
  target,
  hasPending,
  readFile,
  onDone,
}: Viewing & {
  target: LineTarget;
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
          {!hasPending && (
            <Button
              type="button"
              variant="outline"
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
          <Button type="submit" size="sm" disabled={busy || !body.trim()}>
            {busy && <Spinner />}
            {hasPending ? "Add review comment" : "Start a review"}
          </Button>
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
  isAuthor,
  summary,
  onSummary,
  verdict,
  onVerdict,
  onDone,
}: Viewing & {
  /** Called once the review is submitted or discarded, to close the popover. */
  onDone: () => void;
  pendingCount: number;
  isAuthor: boolean;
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
          // You cannot pass judgement on your own request.
          .filter(([value]) => !isAuthor || value === "commented")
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
