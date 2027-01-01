"use client";

import {
  BookMarked,
  CircleDot,
  Code2,
  GitBranch,
  GitFork,
  GitPullRequest,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, use, useState } from "react";

import { Link } from "@/components/link";
import { AppHeader } from "@/components/app-header";
import type { RepositoryWatch } from "@/components/notifications/common";
import { WatchButton } from "@/components/notifications/watch-button";
import { TabLink } from "@/components/tab-link";
import { BranchSelect } from "@/components/repositories/branch-select";
import { ClonePopover } from "@/components/repositories/clone-popover";
import { StarButton } from "@/components/repositories/star-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

import { API_URL, sshCloneUrlFor } from "@/lib/env";
import { splitRevision } from "@/lib/revision";
import { useScrollToCurrent } from "@/lib/use-scroll-to-current";
import { cn } from "@/lib/utils";
import { atLeast } from "@ghost/permissions";
import type { RepositoryFrameProps } from "@/types/repository";

import { FileFinder } from "./file-finder";
import { FileTree } from "./file-tree";
import { FILE_TREE_COLLAPSED_COOKIE } from "./file-tree-cookie";

// pages under the code tab that are not a view of the tree, and so have no branch to pick
const OWN_HEADER_VIEWS = new Set([
  "search",
  "releases",
  "tags",
  "branches",
  "commit",
]);

export function RepositoryFrame({
  viewer,
  viewerRole,
  username,
  slug,
  name,
  description,
  visibility,
  defaultBranch,
  branches,
  starCount,
  viewerHasStarred,
  watch,
  forkCount,
  openPullRequestCount,
  openIssueCount,
  parent,
  fileTreeCollapsed,
  about,
  sidebar,
  children,
}: RepositoryFrameProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [view, ...rest] = pathname
    .split("/")
    .slice(3)
    .filter(Boolean)
    .map(decodeURIComponent);

  const isFile = view === "blob" || view === "blame";
  const hasRev = view === "tree" || isFile || view === "commits";
  const { revision, path } = splitRevision(hasRev ? rest : [], branches ?? []);
  const rev = revision || defaultBranch;
  const segments = (view === "tree" || isFile) && path ? path.split("/") : [];
  const onBranch = rev != null && (branches ?? []).includes(rev);

  const base = `/${username}/${slug}`;
  const treeBase = `${base}/tree/${encodeURIComponent(rev ?? "")}`;

  const tabs = [
    { value: "code", label: "Code", icon: Code2, href: base, count: null },
    {
      value: "issues",
      label: "Issues",
      icon: CircleDot,
      href: `${base}/issues`,
      count: openIssueCount,
    },
    {
      value: "pulls",
      label: "Pull requests",
      icon: GitPullRequest,
      href: `${base}/pulls`,
      count: openPullRequestCount,
    },
    ...(atLeast(viewerRole, "maintain")
      ? [
          {
            value: "settings",
            label: "Settings",
            icon: Settings,
            href: `${base}/settings`,
            count: null,
          },
        ]
      : []),
  ];
  // a single pull request lives at `pull/<n>`, as on GitHub, under the pull requests tab
  const activeTab =
    view === "pull"
      ? "pulls"
      : view === "pulls" || view === "issues" || view === "settings"
        ? view
        : "code";
  const tabsNav = useScrollToCurrent(activeTab);
  // the root of the repository only: a file or a subdirectory has nothing to say about the repository as a whole
  const showSidebar = activeTab === "code" && view === undefined;
  const showTree = isFile && rev != null;
  const [treeCollapsed, setTreeCollapsed] = useState(fileTreeCollapsed);
  // a narrow screen has no room beside the file, so there the tree waits behind its toggle
  const [treeShown, setTreeShown] = useState(false);

  return (
    // a diff widens the headers along with the page, so their edges always line up
    <div className="flex min-h-full flex-col [--page-width:72rem] has-[[data-full-width]]:[--page-width:90rem]">
      <AppHeader
        username={viewer}
        repository={{ owner: username, slug, defaultBranch }}
      />

      <div className="border-b bg-muted/30">
        <div className="mx-auto flex w-full max-w-(--page-width) flex-col gap-4 px-4 pt-6 md:px-6">
          {/* On a phone this is one column: the icon stays beside the name, and the actions get a full-width row under the description. */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
            <div className="flex min-w-0 flex-1 gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background max-sm:hidden">
                <BookMarked className="size-4.5 text-muted-foreground" />
              </div>

              {/* at least as tall as the icon and centred on it, so the name alone, or the name with its fork line, lines up with it */}
              <div className="flex min-h-9 min-w-0 flex-col justify-center gap-1">
                {/* one run of text, so a long name wraps like a sentence and the badge follows its last word */}
                <h1 className="text-lg leading-6 wrap-anywhere">
                  <Link
                    href={`/${username}`}
                    className="text-muted-foreground hover:text-foreground hover:underline"
                  >
                    {username}
                  </Link>{" "}
                  <span className="text-muted-foreground/60">/</span>{" "}
                  <Link href={base} className="font-semibold hover:underline">
                    {name}
                  </Link>{" "}
                  <Badge
                    variant="outline"
                    className="ml-1 align-middle capitalize"
                  >
                    {visibility}
                  </Badge>
                </h1>

                {parent && (
                  <p className="text-xs text-muted-foreground">
                    forked from{" "}
                    <Link
                      href={`/${parent.username}/${parent.slug}`}
                      className="hover:text-foreground hover:underline"
                    >
                      {parent.username}/{parent.name}
                    </Link>
                  </p>
                )}

                {description && (
                  <p className="max-w-2xl text-sm text-muted-foreground">
                    {description}
                  </p>
                )}
              </div>
            </div>

            <div className="flex shrink-0 gap-2 sm:ml-auto">
              {viewer && (
                <Suspense fallback={<Skeleton className="h-7 w-20" />}>
                  <StreamedWatchButton
                    username={username}
                    repo={slug}
                    watch={watch}
                  />
                </Suspense>
              )}
              <StarButton
                username={username}
                slug={slug}
                starCount={starCount}
                viewerHasStarred={viewerHasStarred}
                signedIn={Boolean(viewer)}
              />
              <Button variant="outline" size="sm" asChild>
                <Link href={`${base}/fork`}>
                  <GitFork data-icon="inline-start" />
                  Fork
                  <span className="ml-1 text-muted-foreground tabular-nums">
                    {forkCount}
                  </span>
                </Link>
              </Button>
            </div>
          </div>

          <nav ref={tabsNav} className="-mb-px flex gap-1 overflow-x-auto">
            {tabs.map(({ value, label, icon: Icon, href, count }) => (
              <TabLink key={value} href={href} active={activeTab === value}>
                <Icon className="size-4 max-sm:hidden" />
                {label}
                {count !== null && (
                  <Suspense
                    fallback={<Skeleton className="h-5 w-6 rounded-full" />}
                  >
                    <TabCount count={count} />
                  </Suspense>
                )}
              </TabLink>
            ))}
          </nav>
        </div>
      </div>

      <main className="mx-auto w-full max-w-(--page-width) flex-1 px-4 py-6 md:px-6">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
          <div className="flex min-w-0 flex-1 flex-col gap-4">
            {activeTab === "code" && !OWN_HEADER_VIEWS.has(view) && rev && (
              // one row on a phone too: the select gives way first, and the count drops its word
              <div className="flex items-center gap-3">
                <BranchSelect
                  branches={branches ?? []}
                  value={onBranch ? rev : ""}
                  onValueChange={(branch) =>
                    router.push(`${base}/tree/${encodeURIComponent(branch)}`)
                  }
                  placeholder={
                    // a sha is shortened; a tag reads in full
                    /^[0-9a-f]{40}$/.test(rev) ? rev.slice(0, 7) : rev
                  }
                  className="w-[180px] min-w-0 shrink"
                />
                <Link
                  href={`${base}/branches`}
                  className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground hover:text-foreground hover:underline"
                >
                  <GitBranch className="size-4" />
                  <span className="font-medium tabular-nums">
                    {branches?.length ?? 0}
                  </span>
                  <span className="max-sm:sr-only">
                    {branches?.length === 1 ? "branch" : "branches"}
                  </span>
                </Link>
                <div className="ml-auto flex items-center gap-2">
                  <FileFinder
                    base={base}
                    username={username}
                    slug={slug}
                    revision={rev}
                  />
                  <ClonePopover
                    cloneUrl={`${API_URL}/${username}/${slug}.git`}
                    sshCloneUrl={sshCloneUrlFor(username, slug)}
                    // an empty repository has a default branch but nothing to archive
                    archiveHref={
                      rev && branches?.length
                        ? `${base}/archive/${encodeURIComponent(rev)}.zip`
                        : undefined
                    }
                  />
                </div>
              </div>
            )}
            {segments.length > 0 && (
              <nav className="flex items-start gap-1 text-sm">
                {showTree && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={treeShown ? "Hide files" : "Show files"}
                      aria-expanded={treeShown}
                      onClick={() => setTreeShown(!treeShown)}
                      className="lg:hidden"
                    >
                      {treeShown ? <PanelLeftClose /> : <PanelLeftOpen />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={treeCollapsed ? "Show files" : "Hide files"}
                      aria-expanded={!treeCollapsed}
                      onClick={() => {
                        setTreeCollapsed(!treeCollapsed);
                        document.cookie = `${FILE_TREE_COLLAPSED_COOKIE}=${treeCollapsed ? 0 : 1}; path=/; max-age=31536000; samesite=lax`;
                      }}
                      className="max-lg:hidden"
                    >
                      {treeCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
                    </Button>
                  </>
                )}
                {/* one run of text, so a long path wraps like a sentence */}
                <div className="min-w-0 leading-7 wrap-anywhere">
                  <Link
                    href={treeBase}
                    className="text-primary hover:underline"
                  >
                    {name}
                  </Link>
                  {segments.map((segment, index) => {
                    const isLast = index === segments.length - 1;
                    const href = `${treeBase}/${segments
                      .slice(0, index + 1)
                      .map(encodeURIComponent)
                      .join("/")}`;

                    return (
                      <span key={href}>
                        {" "}
                        <span className="text-muted-foreground">/</span>{" "}
                        {isLast ? (
                          <span className="font-semibold">{segment}</span>
                        ) : (
                          <Link
                            href={href}
                            className="text-primary hover:underline"
                          >
                            {segment}
                          </Link>
                        )}
                      </span>
                    );
                  })}
                </div>
              </nav>
            )}

            {showTree ? (
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                <aside
                  className={cn(
                    "max-h-96 shrink-0 overflow-y-auto rounded-lg border [scrollbar-color:transparent_transparent] [scrollbar-width:thin] hover:[scrollbar-color:var(--border)_transparent] lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:w-64",
                    !treeShown && "max-lg:hidden",
                    treeCollapsed && "lg:hidden",
                  )}
                >
                  <FileTree
                    base={base}
                    username={username}
                    slug={slug}
                    revision={rev}
                    current={path}
                  />
                </aside>
                <div className="min-w-0 flex-1">{children}</div>
              </div>
            ) : (
              children
            )}
          </div>

          {showSidebar ? (
            <aside className="flex w-full flex-col gap-6 lg:w-72 lg:shrink-0">
              {about}
              {sidebar}
            </aside>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function TabCount({ count }: { count: Promise<number | undefined> }) {
  const value = use(count);
  if (value === undefined) return null;
  return (
    <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs tabular-nums">
      {value}
    </span>
  );
}

function StreamedWatchButton({
  watch,
  ...props
}: {
  username: string;
  repo: string;
  watch: Promise<RepositoryWatch | null>;
}) {
  const value = use(watch);
  return value && <WatchButton {...props} watch={value} />;
}
