"use client";

import { ChevronDown, ChevronRight, ListTreeIcon } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { CodeSkeleton } from "@/components/code-skeleton";
import { SideDrawer } from "@/components/side-drawer";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { CountedDiffFile, LazyFileDiffsProps } from "@/types/diffs";
import type { FileViewedState } from "@/types/pull-request";

import { DiffBar, type DiffStyle } from "./diff-bar";
import {
  byPath,
  isFilterShortcut,
  isTypingTarget,
  readDiffStyle,
  topmostFile,
} from "./diff-state";
import { FileDiffs } from "./file-diffs";
import { FileTree } from "./file-tree";

// the app header is 3.5rem plus its border; the bar sits below it and everything pinned or scrolled to reads these
const PINNED_HEIGHTS = {
  "--header-height": "57px",
  "--bar-height": "48px",
} as CSSProperties;

const NOTHING_VIEWED: Record<string, FileViewedState> = {};

/** A diff as it is read anywhere in Ghost: a pinned bar, the tree of changed files, and the files, on a page as wide as the frame allows. */
export function DiffWorkspace({
  files,
  viewed = NOTHING_VIEWED,
  onToggleViewed,
  actions,
  notice,
  empty,
  ignoreWhitespace,
  ...diffs
}: Pick<
  LazyFileDiffsProps,
  | "patchUrl"
  | "annotations"
  | "headers"
  | "onLineComment"
  | "selected"
  | "loadContents"
  | "ignoreWhitespace"
> & {
  files: CountedDiffFile[];
  viewed?: Record<string, FileViewedState>;
  /** Left out where files are not marked as viewed. */
  onToggleViewed?: (path: string) => void;
  /** At the end of the bar. */
  actions?: ReactNode;
  /** Above the first file. */
  notice?: ReactNode;
  /** Said when there is no file to show. */
  empty: string;
}) {
  // a file folds while viewed unless the reader opened or closed it by hand
  const [folded, setFolded] = useState<ReadonlyMap<string, boolean>>(new Map());
  const toggleViewed =
    onToggleViewed &&
    ((path: string) => {
      // marking a file starts it folded again, unmarking opens it
      setFolded((state) => {
        const next = new Map(state);
        next.delete(path);
        return next;
      });
      onToggleViewed(path);
    });
  const { diffStyle, setDiffStyle } = useDiffStyle();
  const root = useRef<HTMLDivElement>(null);
  const { current, fileRef, select } = useCurrentFile(files, root);
  const phone = useMediaQuery("(max-width: 767px)");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const filter = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !isFilterShortcut(event) ||
        isTypingTarget(event.target as HTMLElement)
      )
        return;
      event.preventDefault();
      // On a phone the tree lives in the drawer, which focuses its filter as it opens.
      if (phone) setDrawerOpen(true);
      else filter.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phone]);

  const collapsed = byPath<boolean>();
  const headerActions = byPath<ReactNode>();
  for (const { path } of files) {
    collapsed[path] = folded.get(path) ?? viewed[path] === "VIEWED";
    headerActions[path] = (
      <span className="flex items-center gap-3">
        {toggleViewed && (
          <ViewedToggle
            state={viewed[path]}
            onToggle={() => toggleViewed(path)}
          />
        )}
        <FoldToggle
          path={path}
          folded={collapsed[path]}
          onToggle={() =>
            setFolded((state) => new Map(state).set(path, !collapsed[path]))
          }
        />
      </span>
    );
  }

  const tree = (
    onSelect: (path: string) => void,
    filterRef?: RefObject<HTMLInputElement | null>,
  ) => (
    <FileTree
      filterRef={filterRef}
      files={files}
      viewed={viewed}
      current={current}
      onToggleViewed={toggleViewed}
      onSelect={onSelect}
    />
  );

  return (
    <div
      ref={root}
      data-full-width
      style={PINNED_HEIGHTS}
      className="flex flex-col gap-4"
    >
      <DiffBar
        viewedCount={
          toggleViewed
            ? files.filter(({ path }) => viewed[path] === "VIEWED").length
            : null
        }
        files={files}
        diffStyle={diffStyle}
        onDiffStyle={setDiffStyle}
        ignoreWhitespace={ignoreWhitespace}
      >
        {actions}
      </DiffBar>

      <div className="flex items-start gap-4">
        {files.length > 0 && (
          <>
            <aside className="sticky top-[calc(var(--header-height)+var(--bar-height)+8px)] hidden max-h-[calc(100dvh-var(--header-height)-var(--bar-height)-16px)] w-72 shrink-0 overflow-y-auto md:block">
              {tree(select, filter)}
            </aside>
            <SideDrawer
              label="Changed files"
              icon={<ListTreeIcon />}
              title="Changed files"
              open={drawerOpen}
              onOpenChange={setDrawerOpen}
            >
              {/* The page cannot scroll under the open drawer, so it closes first. */}
              {tree((path) => {
                setDrawerOpen(false);
                requestAnimationFrame(() => select(path));
              })}
            </SideDrawer>
          </>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {notice}
          {files.length === 0 ? (
            <p className="rounded-lg border border-dashed py-16 text-center text-sm text-muted-foreground">
              {empty}
            </p>
          ) : (
            <FileDiffs
              {...diffs}
              files={files}
              diffStyle={phone ? "unified" : diffStyle}
              collapsed={collapsed}
              headerActions={headerActions}
              ignoreWhitespace={ignoreWhitespace}
              fileRef={fileRef}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** The workspace's bar, tree and first files while they load, at the width it takes. */
export function DiffWorkspaceSkeleton() {
  return (
    <div data-full-width className="flex flex-col gap-4">
      <div className="flex h-12 items-center border-b">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="ml-auto h-7 w-32" />
      </div>
      <div className="flex items-start gap-4">
        <Skeleton className="hidden h-96 w-72 shrink-0 rounded-lg md:block" />
        <div className="min-w-0 flex-1">
          <CodeSkeleton files={3} />
        </div>
      </div>
    </div>
  );
}

const DIFF_STYLE_KEY = "ghost:diff-style";

/** Split or unified, kept in this browser; the server render and hydration use split. */
function useDiffStyle() {
  const diffStyle = useSyncExternalStore(
    (notify) => {
      window.addEventListener("storage", notify);
      return () => window.removeEventListener("storage", notify);
    },
    () => readDiffStyle(localStorage.getItem(DIFF_STYLE_KEY)),
    (): DiffStyle => "split",
  );
  const setDiffStyle = (style: DiffStyle) => {
    localStorage.setItem(DIFF_STYLE_KEY, style);
    // The storage event only reaches other tabs, so this one is told by hand.
    window.dispatchEvent(new StorageEvent("storage", { key: DIFF_STYLE_KEY }));
  };
  return { diffStyle, setDiffStyle };
}

/** The file under the review bar, which the tree marks, and the way to scroll another into view. */
function useCurrentFile(
  files: CountedDiffFile[],
  root: RefObject<HTMLElement | null>,
) {
  const elements = useRef(new Map<string, HTMLElement>());
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    const style = getComputedStyle(root.current!);
    const pinned =
      parseFloat(style.getPropertyValue("--header-height")) +
      parseFloat(style.getPropertyValue("--bar-height"));
    // The band just under the sticky bar: a file counts while any of it is there. Each callback reports only the files that crossed its edge, so the band is kept across them.
    const band = new Set<Element>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries)
          if (isIntersecting) band.add(target);
          else band.delete(target);
        const path = topmostFile(
          band,
          elements.current,
          (element) => element.getBoundingClientRect().top,
        );
        if (path !== undefined) setCurrent(path);
      },
      { rootMargin: `-${pinned}px 0px -70% 0px` },
    );
    for (const element of elements.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [files, root]);

  const fileRef = useCallback(
    (path: string) => (element: HTMLElement | null) => {
      if (element) {
        element.style.scrollMarginTop =
          "calc(var(--header-height) + var(--bar-height) + 8px)";
        elements.current.set(path, element);
      } else elements.current.delete(path);
    },
    [],
  );
  const select = (path: string) =>
    elements.current.get(path)?.scrollIntoView({ block: "start" });

  return { current, fileRef, select };
}

function FoldToggle({
  path,
  folded,
  onToggle,
}: {
  path: string;
  folded: boolean;
  onToggle: () => void;
}) {
  const Icon = folded ? ChevronRight : ChevronDown;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-expanded={!folded}
      aria-label={`${folded ? "Expand" : "Collapse"} ${path}`}
      onClick={onToggle}
    >
      <Icon />
    </Button>
  );
}

function ViewedToggle({
  state,
  onToggle,
}: {
  state: FileViewedState | undefined;
  onToggle: () => void;
}) {
  return (
    <span className="flex items-center gap-2 font-sans text-sm">
      {state === "DISMISSED" && (
        <span className="text-muted-foreground">Changed since last view</span>
      )}
      <label className="flex cursor-pointer items-center gap-1.5">
        <Checkbox checked={state === "VIEWED"} onCheckedChange={onToggle} />
        Viewed
      </label>
    </span>
  );
}
