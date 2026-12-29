import type { Side } from "../side.ts";

/** One unit of sync work, stored as a queued job, so it is plain data rather than a closure. */
export type SyncAction =
  | { kind: "refs"; refs: string[] }
  | { kind: "pull"; from: Side; number: number }
  | { kind: "review"; from: Side; pullNumber: number; key: string }
  | {
      kind: "review_comment";
      from: Side;
      pullNumber: number;
      key: string;
      deleted: boolean;
    }
  /** `key` names the thread's first comment, which stands for the thread on both hosts. */
  | {
      kind: "review_thread";
      from: Side;
      pullNumber: number;
      key: string;
      resolved: boolean;
    }
  | { kind: "issue"; from: Side; number: number; deleted: boolean }
  /** Issues only: GitHub cannot pin a pull request, so those pins stay on Ghost. */
  | { kind: "pin"; from: Side; number: number }
  | {
      kind: "comment";
      from: Side;
      issueNumber: number;
      key: string;
      deleted: boolean;
    }
  /** `previousName` when the label was renamed, from `changes.name.from` of either host's `label.edited`. */
  | {
      kind: "label";
      from: Side;
      name: string;
      deleted: boolean;
      previousName?: string;
    }
  | { kind: "check_run"; from: Side; id: string }
  /** `latest` when someone just made it the latest, which the state alone cannot tell from a host falling back to it. */
  | { kind: "release"; from: Side; tag: string; latest?: true }
  /** `key` is the release's id as `from`'s webhooks give it: another release may already stand on its tag. */
  | { kind: "release_deleted"; from: Side; key: string }
  /** Every context's newest status on `sha` is copied at once, so repeated status events on one commit collapse into one waiting job. */
  | { kind: "status"; from: Side; sha: string }
  | { kind: "sync_check"; sha: string }
  /** Someone re-ran a check on Ghost: sync again, then copy whatever runs and statuses `sha` already has, since their events may have been missed. */
  | { kind: "rerun"; sha: string }
  /** Someone asked to delete the branches of fork pull requests that have closed. */
  | { kind: "cleanup" }
  /** `resume` continues a run a rate limit stopped: `side`'s items from `number` down are left, and what changed since `startedAt` belongs to the next run. */
  | {
      kind: "reconcile";
      resume?: { side: Side; number: number; startedAt: string };
    };

export type ReconcileResume = Extract<
  SyncAction,
  { kind: "reconcile" }
>["resume"];
