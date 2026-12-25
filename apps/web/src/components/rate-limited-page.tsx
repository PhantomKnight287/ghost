"use client";

import { useEffect, useState } from "react";

import { ErrorPage } from "@/components/error-page";
import { Button } from "@/components/ui/button";

/** Shown in place of a page the API refused to answer for, until asking again can work. */
export function RateLimitedPage({
  retryAfter,
  retry,
}: {
  retryAfter: number;
  retry: () => void;
}) {
  const [seconds, setSeconds] = useState(retryAfter);

  useEffect(() => {
    // Counted from the clock, since a background tab's timers run late.
    const end = Date.now() + retryAfter * 1000;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setSeconds(left);
      if (left === 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAfter]);

  return (
    <ErrorPage
      status={429}
      title="Too many requests"
      description="You opened a lot of pages in a short time. Nothing is broken."
    >
      <Button onClick={retry} disabled={seconds > 0} className="tabular-nums">
        {seconds > 0 ? `Try again in ${seconds}s` : "Try again"}
      </Button>
    </ErrorPage>
  );
}
