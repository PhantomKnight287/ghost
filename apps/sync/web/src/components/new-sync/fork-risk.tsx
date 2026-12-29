import { Callout } from "../ui/callout.tsx";

/** What syncing pull requests from forks puts in each repository, and the box that has to be ticked before a sync starts. */
export function ForkRisk({
  accepted,
  onChange,
}: {
  accepted: boolean;
  onChange: (accepted: boolean) => void;
}) {
  return (
    <Callout
      tone="warning"
      title="Pull requests from forks bring in outside code"
    >
      <p>
        Their commits are pushed to branches inside the other repository:{" "}
        <code className="font-mono">github-pr/*</code> on Ghost and{" "}
        <code className="font-mono">ghost-pr/*</code> on GitHub. CI that runs on
        every branch will run that code with whatever secrets it holds, so leave
        these branches out of it.
      </p>
      <label className="mt-3 flex items-start gap-2.5 font-medium">
        <input
          type="checkbox"
          checked={accepted}
          onChange={(event) => onChange(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-amber-700 dark:accent-amber-400"
        />
        I understand that risk
      </label>
    </Callout>
  );
}
