import { ChevronLeft, ChevronRight } from "lucide-react";

import { Link } from "@/components/link";
import { Button } from "@/components/ui/button";

/** Steps through a pull request's commits. Both arrows always show, so the control keeps its place from the first commit to the last. */
export function CommitStepper({
  base,
  position,
  total,
  previousSha,
  nextSha,
}: {
  base: string;
  position: number;
  total: number;
  previousSha: string | null;
  nextSha: string | null;
}) {
  return (
    <div className="flex items-center gap-1 text-sm text-muted-foreground">
      <Step
        href={previousSha && `${base}/${previousSha}`}
        label="Previous commit"
        icon={<ChevronLeft />}
      />
      <span className="tabular-nums">
        {position} of {total}
      </span>
      <Step
        href={nextSha && `${base}/${nextSha}`}
        label="Next commit"
        icon={<ChevronRight />}
      />
    </div>
  );
}

function Step({
  href,
  label,
  icon,
}: {
  href: string | null;
  label: string;
  icon: React.ReactNode;
}) {
  return href ? (
    <Button variant="ghost" size="icon-sm" asChild>
      <Link href={href} aria-label={label}>
        {icon}
      </Link>
    </Button>
  ) : (
    <Button variant="ghost" size="icon-sm" aria-label={label} disabled>
      {icon}
    </Button>
  );
}
