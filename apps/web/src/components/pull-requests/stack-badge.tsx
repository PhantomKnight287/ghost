import { Layers } from "lucide-react";

/** Where a request sits in its stack, small enough for a list row: the layers icon and "2/3". */
export function StackBadge({
  stack,
}: {
  stack: { number: number; size: number; position: number } | null;
}) {
  if (!stack) return null;
  const label = `Stack #${stack.number}, pull request ${stack.position} of ${stack.size}`;
  return (
    <span
      title={label}
      aria-label={label}
      className="ml-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 align-middle text-xs font-medium text-muted-foreground tabular-nums"
    >
      <Layers className="size-3" aria-hidden />
      {stack.position}/{stack.size}
    </span>
  );
}
