import type { Side } from "./side.ts";
import type { SyncAction } from "./sync/action.ts";

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1000;
/** A longer wait fails the request instead of holding a worker: a rate limit puts its job back until the limit resets, anything else drops it for the next reconcile. */
const MAX_WAIT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** A release asset may be gigabytes. */
const FILE_TIMEOUT_MS = 60 * 60_000;

export class RestError extends Error {
  /** Which host answered, once a caller that knows has said so. */
  side?: Side;
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    const detail = (Array.isArray(body) ? body[0] : body) as
      | { message?: string }
      | null
      | undefined;
    super(detail?.message ? `${status} ${detail.message}` : String(status));
  }
}

/** A host refused on a rate limit that outlasts the retries here. Not a RestError: GitHub answers some with the 403 that otherwise means access was lost. */
export class RateLimitedError extends Error {
  /** What to run once the limit resets, when picking up where the job stopped differs from running it again. */
  resume?: SyncAction;
  constructor(
    readonly status: number,
    /** How long until the host is worth asking again. */
    readonly waitMs: number,
  ) {
    super(`${status} rate limited for ${Math.ceil(waitMs / 1000)}s`);
  }
}

/** A file streamed to a host, which needs its size up front. */
export type Upload = { body: ReadableStream; type: string; size: number };

export type Rest = {
  request: <T>(method: string, path: string, body?: unknown) => Promise<T>;
  paginate: <T>(path: string) => AsyncGenerator<T>;
  graphql: <T>(query: string, variables: Record<string, unknown>) => Promise<T>;
  /** The raw bytes at `path`. */
  download: (path: string) => Promise<ReadableStream>;
  /** POSTs a file to an absolute `url`, since GitHub takes uploads on a host of their own. */
  upload: <T>(url: string, file: Upload) => Promise<T>;
};

const nextLink = (link: string | null) =>
  link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];

/** Error pages from proxies in front of a host are HTML, not JSON. */
const parse = (text: string): unknown => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return { message: text.slice(0, 200) };
  }
};

/** How long the host asked us to wait, or null when it did not say. */
function hostWait(response: Response, now: number) {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    const wait = Number.isFinite(seconds)
      ? seconds * 1000
      : Date.parse(retryAfter) - now;
    return Number.isNaN(wait) ? null : Math.max(0, wait);
  }
  // GitHub's primary rate limit: the quota is spent until `x-ratelimit-reset` (epoch seconds).
  if (response.headers.get("x-ratelimit-remaining") === "0")
    return Math.max(
      0,
      Number(response.headers.get("x-ratelimit-reset")) * 1000 - now,
    );
  return null;
}

/** The host refused before doing any work, so even a POST is safe to send again. */
const isRateLimited = (response: Response, body: unknown) =>
  response.status === 429 ||
  // GraphQL answers a spent quota with a 200, like any other error of its own.
  (response.status === 200 &&
    (
      body as { errors?: { type?: string; message?: string }[] } | null
    )?.errors?.some(
      ({ type, message }) =>
        type?.startsWith("RATE_LIMIT") || /rate limit/i.test(message ?? ""),
    )) ||
  (response.status === 403 &&
    (response.headers.get("x-ratelimit-remaining") === "0" ||
      /secondary rate limit/i.test(
        (body as { message?: string } | null)?.message ?? "",
      )));

export function createRest({
  baseUrl,
  graphqlUrl,
  token,
  fetch = globalThis.fetch,
  sleep = (ms) => Bun.sleep(ms),
  now = Date.now,
}: {
  baseUrl: string;
  graphqlUrl: string;
  token: () => Promise<string>;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Rest {
  const send = async (
    method: string,
    url: string,
    body?: unknown,
    {
      replayable = method !== "POST",
      raw = false,
      file,
    }: { replayable?: boolean; raw?: boolean; file?: Upload } = {},
  ) => {
    for (let attempt = 1; ; attempt++) {
      const headers: Record<string, string> = {
        authorization: `Bearer ${await token()}`,
        accept: raw
          ? "application/octet-stream"
          : "application/vnd.github+json",
      };
      if (body !== undefined) headers["content-type"] = "application/json";
      if (file) {
        headers["content-type"] = file.type;
        headers["content-length"] = String(file.size);
      }
      // A stream is spent by its first send, even one refused on a rate limit.
      const last = attempt === MAX_ATTEMPTS || file !== undefined;
      const backoff = BASE_DELAY_MS * 2 ** (attempt - 1);

      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body:
            file?.body ??
            (body === undefined ? undefined : JSON.stringify(body)),
          signal: AbortSignal.timeout(
            raw || file ? FILE_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
          ),
        });
      } catch (error) {
        // A dropped connection or a timeout may have reached the host, so only a request that can be replayed goes again.
        if (!replayable || last) throw error;
        await sleep(backoff);
        continue;
      }
      if (raw && response.ok) return { data: response.body, link: null };
      const data = parse(await response.text());
      const rateLimited = isRateLimited(response, data);
      if (response.ok && !rateLimited)
        return { data, link: response.headers.get("link") };

      // A 5xx on a POST may still have created the item; sending it again could create it twice.
      const retryable = rateLimited || (response.status >= 500 && replayable);
      const wait = hostWait(response, now()) ?? backoff;
      if (!retryable || last || wait > MAX_WAIT_MS)
        throw rateLimited
          ? new RateLimitedError(response.status, Math.max(wait, MAX_WAIT_MS))
          : new RestError(response.status, data ?? null);
      await sleep(wait);
    }
  };

  return {
    request: async <T>(method: string, path: string, body?: unknown) =>
      (await send(method, `${baseUrl}${path}`, body)).data as T,

    async *paginate<T>(path: string) {
      let url: string | undefined = `${baseUrl}${path}`;
      while (url) {
        const { data, link } = await send("GET", url);
        // Search and installation listings wrap the page as { total_count, <key>: [...] }.
        const items = Array.isArray(data)
          ? data
          : Object.values(data as object).find(Array.isArray);
        yield* (items ?? []) as T[];
        url = nextLink(link);
      }
    },

    download: async (path) =>
      (await send("GET", `${baseUrl}${path}`, undefined, { raw: true }))
        .data as ReadableStream,

    upload: async <T>(url: string, file: Upload) =>
      (await send("POST", url, undefined, { file })).data as T,

    graphql: async <T>(query: string, variables: Record<string, unknown>) => {
      // A query only reads, so it can be sent again; a mutation cannot.
      const { data } = await send(
        "POST",
        graphqlUrl,
        { query, variables },
        { replayable: !/^\s*mutation\b/.test(query) },
      );
      const result = data as { data: T; errors?: unknown[] };
      if (result.errors?.length) throw new RestError(200, result.errors);
      return result.data;
    },
  };
}
