"use client";

import { Link } from "@/components/link";
import { ErrorPage } from "@/components/error-page";
import { RateLimitedPage } from "@/components/rate-limited-page";
import { Button } from "@/components/ui/button";
import { retryAfterOf } from "@/lib/api/rate-limited";

export default function ErrorBoundary({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const retryAfter = retryAfterOf(error.digest);
  if (retryAfter !== null)
    return <RateLimitedPage retryAfter={retryAfter} retry={retry} />;

  return (
    <ErrorPage
      status={500}
      title="Something went wrong"
      description="The page failed to load. Trying again often works."
      digest={error.digest}
    >
      <Button onClick={retry}>Try again</Button>
      <Button asChild variant="outline">
        <Link href="/">Go home</Link>
      </Button>
    </ErrorPage>
  );
}
