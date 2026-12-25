"use client";

import { CircleCheck, CircleX, MessageSquare } from "lucide-react";
import { useRouter } from "next/navigation";
import { useAction } from "next-safe-action/hooks";
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { cn } from "cn";

import { DiffHunk } from "@/components/diffs/diff-hunk";
import { FromNowHoverCard } from "@/components/from-now-card";
import { EditHistory } from "@/components/issues/edit-history";
import { CommentItem, commentAnchor } from "@/components/issues/comments";
import { UserLink } from "@/components/users/user-link";
import {
  applySuggestion,
  dismissReview,
  replyToReviewComment,
  resolveReviewThread,
} from "@/components/pull-requests/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { MarkdownEditor } from "@/components/markdown-editor/markdown-editor";
import type {
  PullRequestReview,
  ReviewThread as ReviewThreadData,
} from "@/types/pull-request";

const verdicts = {
  approved: {
    icon: CircleCheck,
    text: "approved these changes",
    tone: "text-emerald-500",
  },
  changes_requested: {
    icon: CircleX,
    text: "requested changes",
    tone: "text-red-500",
  },
  commented: {
    icon: MessageSquare,
    text: "reviewed",
    tone: "text-muted-foreground",
  },
} as const;

type Viewing = {
  username: string;
  repo: string;
  number: number;
  viewer?: string | null;
  /** May delete anyone's comments and dismiss reviews; editing stays with each comment's author. */
  canModerate: boolean;
  /** May resolve threads: the pull request's author or anyone with write access. Defaults to `canModerate`. */
  canResolve?: boolean;
};

/** A submitted review in the conversation, laid out like GitHub's: a line saying who reviewed and how, then the summary and each file thread as cards of their own beneath it. */
export function ReviewItem({
  review,
  outdated,
  ...viewing
}: Viewing & {
  review: PullRequestReview;
  /** Ids of the threads a later push has outdated. */
  outdated: ReadonlySet<string>;
}) {
  const { icon: Icon, text, tone } = verdicts[review.state ?? "commented"];
  const { username, repo, number, viewer, canModerate } = viewing;
  const dismissable =
    canModerate && review.state !== "commented" && !review.dismissalMessage;

  return (
    <div
      id={`${commentAnchor.review}${review.id}`}
      className="flex scroll-mt-20 flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-1.5 px-4 text-sm text-muted-foreground">
        <Icon className={`size-4 ${tone}`} />
        <UserLink
          username={review.authorUsername}
          name={review.authorName}
          image={review.authorImage}
          avatar="sm"
          via={review.viaApp}
        />
        {text} <FromNowHoverCard date={review.createdAt} />
        {/* a cleared summary has no card below to say it was edited */}
        {!review.body && (
          <EditHistory
            username={username}
            repo={repo}
            targetType="review"
            targetId={review.id}
            lastEdit={review.lastEdit}
          />
        )}
        {review.dismissalMessage && <Badge variant="outline">Dismissed</Badge>}
        {dismissable && <DismissReview {...viewing} reviewId={review.id} />}
      </div>

      {(review.dismissalMessage ||
        review.body ||
        review.comments.length > 0) && (
        <div className="ml-6 flex flex-col gap-3 border-l-2 pl-4">
          {review.dismissalMessage && (
            <p className="text-xs text-muted-foreground">
              {review.dismissedByUsername ? (
                <>
                  <UserLink
                    username={review.dismissedByUsername}
                    name={review.dismissedByName}
                  />{" "}
                  dismissed this review: {review.dismissalMessage}
                </>
              ) : (
                "This review was dismissed as stale: new changes were pushed after it."
              )}
            </p>
          )}

          {review.body && (
            <CommentItem
              kind="review"
              username={username}
              repo={repo}
              number={number}
              commentId={review.id}
              authorUsername={review.authorUsername}
              body={review.body ?? ""}
              lastEdit={review.lastEdit}
              viewer={viewer}
              canModerate={canModerate}
              header={
                <>
                  <UserLink
                    username={review.authorUsername}
                    name={review.authorName}
                    image={review.authorImage}
                    avatar="sm"
                    via={review.viaApp}
                  />
                  left a review
                </>
              }
            />
          )}

          {review.comments.map((thread) => (
            <ThreadCard
              key={thread.id}
              {...viewing}
              thread={thread}
              outdated={outdated.has(thread.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** A line comment thread as a card of its own: where it sits, the lines it was left on, then the thread. */
export function ThreadCard({
  thread,
  outdated,
  pending = false,
  ...viewing
}: Viewing & {
  thread: ReviewThreadData;
  /** A later push changed the file, so the lines no longer point at what was commented. */
  outdated: boolean;
  pending?: boolean;
}) {
  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 font-mono text-xs">
        <span className="text-foreground">{thread.path}</span>
        <span className="text-muted-foreground">
          {thread.startLine
            ? `lines ${thread.startLine}–${thread.line}`
            : `line ${thread.line}`}
        </span>
        {outdated && <Badge variant="outline">Outdated</Badge>}
      </div>
      {thread.diffHunk && !thread.resolved && (
        <div className="border-b">
          <DiffHunk path={thread.path} hunk={thread.diffHunk} />
        </div>
      )}
      <ReviewThread {...viewing} thread={thread} pending={pending} />
    </div>
  );
}

/** What sits between a diff's lines: a muted band across the file holding a plain box, so it never reads as more of the code. */
export function DiffInset({ children }: { children: ReactNode }) {
  return (
    <div className="border-y bg-muted/60 px-4 py-3 font-sans">
      <div className="overflow-hidden rounded-md border bg-background">
        {children}
      </div>
    </div>
  );
}

/** A line comment thread as it sits inside a diff. */
export function InlineReviewThread(props: ComponentProps<typeof ReviewThread>) {
  return (
    <DiffInset>
      <ReviewThread {...props} />
    </DiffInset>
  );
}

/** A line comment, its replies, and a row to reply or resolve. A resolved thread folds to one line until it is opened. A pending comment takes no replies until its review is submitted. */
export function ReviewThread({
  thread,
  pending = false,
  canApply = false,
  ...viewing
}: Viewing & {
  thread: ReviewThreadData;
  pending?: boolean;
  /** The thread's lines still stand on the head and the viewer may push to it, so its suggestions can be applied. */
  canApply?: boolean;
}) {
  const { viewer } = viewing;
  const canResolve =
    Boolean(viewer) && !pending && (viewing.canResolve ?? viewing.canModerate);
  const canReply = Boolean(viewer) && !pending;
  // a resolved thread folds unless the reviewer opened it, or a link points at one of its comments
  const [opened, setOpened] = useState<boolean | null>(null);
  const hash = useLocationHash();
  const linked = [thread, ...thread.replies]
    .map((comment) => `${commentAnchor["review-comment"]}${comment.id}`)
    .find((anchor) => hash === `#${anchor}`);
  const shown = !thread.resolved || (opened ?? Boolean(linked));

  // the browser looked for the anchor while the thread was folded, so it is scrolled to once the thread opens for it
  useEffect(() => {
    if (thread.resolved && linked)
      document.getElementById(linked)?.scrollIntoView({ block: "center" });
  }, [thread.resolved, linked]);
  const resolve = canResolve && <ResolveButton {...viewing} thread={thread} />;

  return (
    <div className="font-sans">
      {thread.resolved && (
        <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground">
          <CircleCheck className="size-4 shrink-0 text-emerald-500" />
          <span className="min-w-0 flex-1">
            {thread.resolvedBy ? (
              <UserLink
                username={thread.resolvedBy.username}
                name={thread.resolvedBy.name}
              />
            ) : (
              "Someone"
            )}{" "}
            marked this conversation as resolved.
          </span>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={shown}
            onClick={() => setOpened(!shown)}
          >
            {shown ? "Hide" : "Show"}
          </Button>
          {resolve}
        </div>
      )}
      {/* folded rather than unmounted, so a link to one of its comments still has a target */}
      <div hidden={!shown}>
        <div className={cn(thread.resolved && "border-t")}>
          {[thread, ...thread.replies].map((comment) => (
            <div key={comment.id} className="border-b last:border-b-0">
              <CommentItem
                kind="review-comment"
                {...viewing}
                commentId={comment.id}
                authorUsername={comment.authorUsername}
                body={comment.body}
                lastEdit={comment.lastEdit}
                header={
                  <>
                    <UserLink
                      username={comment.authorUsername}
                      name={comment.authorName}
                      image={comment.authorImage}
                      avatar="sm"
                      via={comment.viaApp}
                    />
                    <FromNowHoverCard date={comment.createdAt} />
                    {pending && <Badge variant="outline">Pending</Badge>}
                  </>
                }
              />
              {canApply && viewer && /^```suggestion/m.test(comment.body) && (
                <ApplySuggestion {...viewing} commentId={comment.id} />
              )}
            </div>
          ))}
        </div>
        {(canReply || (resolve && !thread.resolved)) && (
          <div className="flex items-start gap-2 border-t bg-muted/30 px-4 py-2">
            {canReply && <ReplyBox {...viewing} commentId={thread.id} />}
            {!thread.resolved && resolve}
          </div>
        )}
      </div>
    </div>
  );
}

const subscribeToHash = (notify: () => void) => {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
};

/** The page's `#fragment`; empty on the server, which never sees it. */
function useLocationHash() {
  return useSyncExternalStore(
    subscribeToHash,
    () => window.location.hash,
    () => "",
  );
}

/** Flips whether the thread is resolved. */
function ResolveButton({
  username,
  repo,
  number,
  thread,
}: Viewing & { thread: ReviewThreadData }) {
  const router = useRouter();
  const resolve = useAction(resolveReviewThread, {
    onSuccess: () => router.refresh(),
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not change this conversation."),
  });

  return (
    <Button
      size="sm"
      variant="outline"
      className="ml-auto shrink-0"
      disabled={resolve.isExecuting}
      onClick={() =>
        resolve.execute({
          username,
          repo,
          number,
          commentId: thread.id,
          resolved: !thread.resolved,
        })
      }
    >
      {resolve.isExecuting ? <Spinner /> : !thread.resolved && <CircleCheck />}
      {thread.resolved ? "Unresolve" : "Resolve conversation"}
    </Button>
  );
}

function ApplySuggestion({
  username,
  repo,
  number,
  commentId,
}: Viewing & { commentId: string }) {
  const router = useRouter();
  const apply = useAction(applySuggestion, {
    onSuccess: () => {
      toast.success("Suggestion committed to the branch.");
      router.refresh();
    },
    onError: ({ error }) =>
      toast.error(error.serverError ?? "Could not apply this suggestion."),
  });

  return (
    <div className="px-4 pb-3">
      <Button
        size="sm"
        variant="outline"
        disabled={apply.isExecuting}
        onClick={() => apply.execute({ username, repo, number, commentId })}
      >
        {apply.isExecuting && <Spinner />}
        Apply suggestion
      </Button>
    </div>
  );
}

function ReplyBox({
  username,
  repo,
  number,
  commentId,
}: Viewing & { commentId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");

  const reply = useAction(replyToReviewComment, {
    onSuccess: () => {
      setBody("");
      setOpen(false);
      router.refresh();
    },
    onError: ({ error }) =>
      toast.error(
        error.validationErrors?.body?._errors?.[0] ??
          error.serverError ??
          "Could not post this reply.",
      ),
  });

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="h-8 min-w-0 flex-1 truncate rounded-md border bg-background px-3 text-left text-sm text-muted-foreground transition-colors hover:border-ring hover:text-foreground"
      >
        Reply…
      </button>
    );
  }

  return (
    <form
      className="flex min-w-0 flex-1 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        reply.execute({ username, repo, number, commentId, body });
      }}
    >
      <MarkdownEditor
        value={body}
        onChange={setBody}
        repository={{ username, repo }}
        rows={3}
        placeholder="Reply"
        autoFocus
        disabled={reply.isExecuting}
      />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={reply.isExecuting}
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={reply.isExecuting || !body.trim()}
        >
          {reply.isExecuting && <Spinner />}
          Reply
        </Button>
      </div>
    </form>
  );
}

function DismissReview({
  username,
  repo,
  number,
  reviewId,
}: Viewing & { reviewId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");

  const dismiss = useAction(dismissReview, {
    onSuccess: () => {
      setOpen(false);
      router.refresh();
    },
    onError: ({ error }) =>
      toast.error(
        error.validationErrors?.message?._errors?.[0] ??
          error.serverError ??
          "Could not dismiss this review.",
      ),
  });

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto"
        onClick={() => setOpen(true)}
      >
        Dismiss
      </Button>
    );
  }

  return (
    <form
      className="ml-auto flex w-full gap-2 sm:w-auto"
      onSubmit={(event) => {
        event.preventDefault();
        dismiss.execute({ username, repo, number, reviewId, message });
      }}
    >
      <Input
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        maxLength={1000}
        placeholder="Why is this review dismissed?"
        autoFocus
        disabled={dismiss.isExecuting}
        className="h-8"
      />
      <Button
        type="submit"
        size="sm"
        disabled={dismiss.isExecuting || !message.trim()}
      >
        {dismiss.isExecuting && <Spinner />}
        Dismiss
      </Button>
    </form>
  );
}
