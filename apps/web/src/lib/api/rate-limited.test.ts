import { describe, expect, it } from "bun:test";

import { RateLimitedError, retryAfterOf } from "./rate-limited";

const refused = (headers = {}) => new Response(null, { status: 429, headers });

describe("RateLimitedError", () => {
  it("carries the API's wait in its digest", () => {
    const error = RateLimitedError.from(refused({ "Retry-After": "42" }));
    expect(retryAfterOf(error.digest)).toBe(42);
    expect(error.message).toBe("Too many requests, try again in 42 seconds");
  });

  it("waits out a whole window when the API does not say", () => {
    expect(retryAfterOf(RateLimitedError.from(refused()).digest)).toBe(60);
  });

  it("is told apart from every other error", () => {
    expect(retryAfterOf("941749303")).toBeNull();
    expect(retryAfterOf(undefined)).toBeNull();
  });
});
