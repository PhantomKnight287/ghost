const DIGEST = /^GHOST_RATE_LIMITED;(\d+)/;

/** The API turned the viewer away for asking too often. Next.js withholds a server error's message in production but passes a digest it is given, so the wait travels in that. */
export class RateLimitedError extends Error {
  readonly digest: string;

  constructor(retryAfter: number) {
    super(`Too many requests, try again in ${retryAfter} seconds`);
    this.digest = `GHOST_RATE_LIMITED;${retryAfter}`;
  }

  /** From the API's answer; a minute, the length of its window, when it does not say. */
  static from(response: Response) {
    return new RateLimitedError(
      Number(response.headers.get("retry-after")) || 60,
    );
  }
}

/** Seconds to wait, when `digest` is a rate-limited error's; null for any other error. */
export function retryAfterOf(digest: string | undefined) {
  const seconds = digest && DIGEST.exec(digest)?.[1];
  return seconds ? Number(seconds) : null;
}
