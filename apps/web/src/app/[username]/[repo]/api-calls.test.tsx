import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";

import { fakeApi } from "@/lib/api/fake-api";

let pathname = "/ada/tools";
const navigation = await import("next/navigation");
mock.module("next/navigation", () => ({
  ...navigation,
  usePathname: () => pathname,
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
mock.module("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const { Providers } = await import("@/components/providers");
const layout = await import("./layout");
const home = await import("./page");
const sidebar = await import("./@sidebar/page");
const noSidebar = await import("./@sidebar/default");
const issues = await import("./issues/page");
const issue = await import("./issues/[number]/page");
const issueLayout = await import("./issues/[number]/layout");
const pulls = await import("./pulls/page");

const REPOSITORY = "/api/repositories/ada/tools";
const now = "2027-01-01T00:00:00.000Z";
const thread = {
  id: "i1",
  number: 1,
  title: "Crash",
  body: "It crashes",
  state: "open",
  authorUsername: "ada",
  authorName: "Ada",
  createdAt: now,
  updatedAt: now,
  labels: [],
  assignedUsers: [],
  commentCount: 0,
  reactions: [],
};
const ANSWERS = {
  [REPOSITORY]: {
    id: "r1",
    owner: "ada",
    slug: "tools",
    name: "tools",
    description: "Tools",
    visibility: "public",
    viewerRole: null,
    starCount: 0,
    forkCount: 0,
    openIssueCount: 1,
    openPullRequestCount: 0,
    import: null,
    parent: null,
  },
  [`${REPOSITORY}/branches`]: { defaultBranch: "main", branches: ["main"] },
  [`${REPOSITORY}/contents`]: {
    ref: "refs/heads/main",
    path: "",
    commit: {
      sha: "a".repeat(40),
      message: "First",
      authorName: "Ada",
      committedAt: now,
    },
    entries: [],
    totalCommits: 1,
  },
  [`${REPOSITORY}/readme`]: { path: "README.md", content: "# Tools" },
  [`${REPOSITORY}/contributors`]: { contributors: [], totalContributors: 0 },
  [`${REPOSITORY}/languages`]: { languages: [] },
  [`${REPOSITORY}/labels`]: { labels: [] },
  [`${REPOSITORY}/issues`]: {
    issues: [thread],
    openCount: 1,
    closedCount: 0,
    nextCursor: null,
  },
  [`${REPOSITORY}/issues/pinned`]: { pinned: [] },
  [`${REPOSITORY}/issues/1`]: thread,
  [`${REPOSITORY}/issues/1/timeline`]: { timeline: [] },
  [`${REPOSITORY}/pulls`]: {
    pullRequests: [],
    openCount: 0,
    closedCount: 0,
    mergedCount: 0,
    nextCursor: null,
  },
};

let restore = () => {};
afterEach(() => restore());

const params = Promise.resolve({ username: "ada", repo: "tools" });
const searchParams = Promise.resolve({});

/** Renders a repository's page inside its layout as a signed-out visitor gets it, and returns its HTML with the endpoints it asked, each once: Next shares one answer among everything in a render that asks the same. */
async function visit(
  path: string,
  page: ReactNode,
  aside: ReactNode = <noSidebar.default />,
  answers: Record<string, unknown> = ANSWERS,
) {
  pathname = `/ada/tools${path}`;
  restore = fakeApi(answers);
  const answer = globalThis.fetch;
  const asked = new Set<string>();
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    asked.add(url.pathname.replace(REPOSITORY, "") || "/");
    return answer(input, init);
  }) as typeof fetch;

  await layout.generateMetadata({
    params,
  } as Parameters<typeof layout.generateMetadata>[0]);
  const element = await layout.default({
    params,
    sidebar: aside,
    children: page,
  } as Parameters<typeof layout.default>[0]);
  const stream = await renderToReadableStream(
    <Providers>{element}</Providers>,
    { onError() {} },
  );
  await stream.allReady;
  return { html: await new Response(stream).text(), asked: [...asked].sort() };
}

type Segment = (props: {
  params: Promise<object>;
  searchParams?: Promise<object>;
  children?: ReactNode;
}) => Promise<ReactNode>;
const Home = home.default as unknown as Segment;
const Sidebar = sidebar.default as unknown as Segment;
const Issues = issues.default as unknown as Segment;
const Issue = issue.default as unknown as Segment;
const IssueLayout = issueLayout.default as unknown as Segment;
const Pulls = pulls.default as unknown as Segment;

// Every call counts against the visitor's rate limit, and one in a layout is made on every page below it. A list that grows here should be worth that.
describe("what a signed-out visitor's page asks of the API", () => {
  const HEADER = ["/", "/branches"];

  test("the repository's first page", async () => {
    const { asked, html } = await visit(
      "",
      <Home params={params} />,
      <Sidebar params={params} />,
    );
    expect(html).toContain("Releases");
    expect(asked).toEqual([
      ...HEADER,
      "/contents",
      "/contributors",
      "/languages",
      "/readme",
      "/releases/latest",
    ]);
  });

  test("the issues, without the first page's sidebar", async () => {
    const { asked, html } = await visit(
      "/issues",
      <Issues params={params} searchParams={searchParams} />,
    );
    expect(html).toContain("Crash");
    expect(html).not.toContain("Releases");
    expect(asked).toEqual([...HEADER, "/issues", "/issues/pinned", "/labels"]);
  });

  test("the pull requests", async () => {
    const { asked } = await visit(
      "/pulls",
      <Pulls params={params} searchParams={searchParams} />,
    );
    expect(asked).toEqual([...HEADER, "/issues/pinned", "/labels", "/pulls"]);
  });

  test("an issue, without a subscription or labels to pick from", async () => {
    const at = Promise.resolve({
      username: "ada",
      repo: "tools",
      number: "1",
    });
    const { asked, html } = await visit(
      "/issues/1",
      <IssueLayout params={at}>
        <Issue params={at} />
      </IssueLayout>,
    );
    expect(html).toContain("It crashes");
    expect(asked).toEqual([...HEADER, "/issues/1", "/issues/1/timeline"]);
  });
});
