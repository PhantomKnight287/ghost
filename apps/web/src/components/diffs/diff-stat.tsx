import { cn } from "@/lib/utils";

/** Lines added and removed, written the same wherever a change is counted. */
export function DiffStat({
  additions,
  deletions,
  className,
}: {
  additions: number;
  deletions: number;
  className?: string;
}) {
  return (
    <span className={cn("shrink-0 font-mono text-xs tabular-nums", className)}>
      <span className="text-emerald-700 dark:text-emerald-400">
        +{additions}
      </span>{" "}
      <span className="text-red-700 dark:text-red-400">−{deletions}</span>
    </span>
  );
}
