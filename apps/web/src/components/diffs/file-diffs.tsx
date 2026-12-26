"use client";

import { Virtualizer } from "@pierre/diffs";
import {
  PatchDiff,
  type PatchDiffProps,
  type SelectedLineRange,
  VirtualizerContext,
} from "@pierre/diffs/react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { Skeleton } from "@/components/ui/skeleton";

import type { LazyFileDiffProps, LazyFileDiffsProps } from "@/types/diffs";

const diffTheme = { light: "pierre-light", dark: "pierre-dark" } as const;

const NO_ANNOTATIONS: NonNullable<LazyFileDiffProps["annotations"]> = [];

/** `moved` when the pull request no longer has the range the page listed its files at. */
type PatchFailure = "moved" | "limited" | "error";

/** A path's entry, never one inherited: a file may be named `__proto__`. */
export const ownEntry = <T,>(
  record: Record<string, T> | undefined,
  path: string,
) => (record && Object.hasOwn(record, path) ? record[path] : undefined);

const selectionKey = (range: SelectedLineRange) =>
  `${range.side}:${range.start}-${range.endSide}:${range.end}`;

/** More than one line, which a plain click on a line number never is. */
export const isMultiLine = (range: SelectedLineRange) =>
  range.start !== range.end ||
  (range.endSide !== undefined && range.endSide !== range.side);

export function patchRequestUrl(
  patchUrl: string,
  path: string,
  ignoreWhitespace?: boolean,
) {
  const url = new URL(patchUrl);
  url.searchParams.set("path", path);
  if (ignoreWhitespace) url.searchParams.set("whitespace", "ignore");
  return url;
}

export function FileDiffs({
  patchUrl,
  files,
  annotations,
  headers,
  onLineComment,
  selected,
  loadContents,
  diffStyle,
  collapsed,
  headerActions,
  ignoreWhitespace,
  fileRef,
}: LazyFileDiffsProps) {
  // The page itself is the scroll container, so the virtualizer is built here rather than with the library's own scroll-box component.
  const [virtualizer] = useState(() =>
    typeof window === "undefined" ? undefined : new Virtualizer(),
  );

  useEffect(() => {
    virtualizer?.setup(document);
    return () => virtualizer?.cleanUp();
  }, [virtualizer]);

  return (
    <DiffsProvider>
      <VirtualizerContext.Provider value={virtualizer}>
        <div className="flex flex-col gap-4">
          {files.map((file) => (
            <LazyFileDiff
              key={file.path}
              patchUrl={patchUrl}
              file={file}
              annotations={ownEntry(annotations, file.path)}
              header={ownEntry(headers, file.path)}
              onLineComment={onLineComment}
              selected={ownEntry(selected, file.path)}
              loadContents={loadContents}
              diffStyle={diffStyle}
              collapsed={ownEntry(collapsed, file.path)}
              headerActions={ownEntry(headerActions, file.path)}
              ignoreWhitespace={ignoreWhitespace}
              fileRef={fileRef}
            />
          ))}
        </div>
      </VirtualizerContext.Provider>
    </DiffsProvider>
  );
}

/** A patch of thousands of files is tens of megabytes, so each file is fetched on its own once it comes near the viewport. */
function LazyFileDiff({
  patchUrl,
  file,
  annotations,
  header,
  onLineComment,
  selected,
  loadContents,
  diffStyle = "split",
  collapsed,
  headerActions,
  ignoreWhitespace,
  fileRef,
}: LazyFileDiffProps) {
  const container = useRef<HTMLElement | null>(null);
  const request = patchRequestUrl(patchUrl, file.path, ignoreWhitespace).href;
  // kept with the request it answers, so a new request shows nothing of the last one's patch or error
  const [loaded, setLoaded] = useState<{
    request: string;
    patch?: string;
    failed?: PatchFailure;
  }>();
  const patch = loaded?.request === request ? loaded.patch : undefined;
  const failed = loaded?.request === request ? loaded.failed : undefined;
  // the lines picked so far, held here so a render mid-drag hands the diff the selection it is making rather than none
  const [picked, setPicked] = useState<SelectedLineRange | null>(null);
  const openOn = selected && selectionKey(selected);
  const [lastOpenOn, setLastOpenOn] = useState(openOn);
  if (openOn !== lastOpenOn) {
    setLastOpenOn(openOn);
    // a form closing clears the lines it was opened on
    if (!openOn) setPicked(null);
  }

  const options = useMemo(
    () =>
      ({
        theme: diffTheme,
        diffStyle,
        collapsed,
        ...(onLineComment && {
          enableGutterUtility: true,
          onGutterUtilityClick: (range: SelectedLineRange) =>
            onLineComment(file.path, range),
          // dragging across line numbers, or a click and a shift-click, picks lines to comment on together
          enableLineSelection: true,
          onLineSelectionChange: setPicked,
          onLineSelected: setPicked,
          onLineSelectionEnd: (range: SelectedLineRange | null) => {
            if (range && isMultiLine(range)) onLineComment(file.path, range);
          },
        }),
        ...(loadContents && {
          loadDiffFiles: async () => {
            const contents = await loadContents(file.path);
            if (!contents)
              throw new Error(`Could not read ${file.path} to expand it.`);
            return {
              oldFile: { name: file.path, contents: contents.oldContents },
              newFile: { name: file.path, contents: contents.newContents },
            };
          },
        }),
      }) as const,
    [diffStyle, collapsed, onLineComment, loadContents, file.path],
  );

  // a submodule's patch is its "Subproject commit" line, which the placeholder states without a fetch
  const patchless = file.binary || Boolean(file.submodule);

  useEffect(() => {
    const node = container.current;
    if (!node || patchless) return;

    const controller = new AbortController();
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();

        fetch(request, { credentials: "include", signal: controller.signal })
          .then(async (response) => {
            if (response.ok)
              return setLoaded({ request, patch: await response.text() });
            setLoaded({
              request,
              failed:
                response.status === 409
                  ? "moved"
                  : response.status === 429
                    ? "limited"
                    : "error",
            });
          })
          .catch(() => {
            if (!controller.signal.aborted)
              setLoaded({ request, failed: "error" });
          });
      },
      { rootMargin: "800px 0px" },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [request, patchless]);

  // stable, so a render of the parent does not detach and reattach every file
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      container.current = node;
      fileRef?.(file.path)(node);
    },
    [fileRef, file.path],
  );

  return (
    // clipped rather than hidden, which would stop the file's header from sticking
    <div ref={ref} className="overflow-clip rounded-lg border">
      <FileDiff
        file={file}
        patch={patch}
        failed={failed}
        options={options}
        // the diff keeps a selection until told otherwise: the open form's lines, else those being picked, else none
        selectedLines={onLineComment ? (selected ?? picked) : undefined}
        annotations={annotations}
        header={header}
        headerActions={headerActions}
        ignoreWhitespace={ignoreWhitespace}
      />
    </div>
  );
}

/** One file's diff once its patch has loaded, or the placeholder that stands in until then. */
export function FileDiff({
  file,
  patch,
  failed,
  options,
  selectedLines,
  annotations,
  header,
  headerActions,
  ignoreWhitespace,
}: Pick<
  LazyFileDiffProps,
  "file" | "annotations" | "header" | "headerActions" | "ignoreWhitespace"
> & {
  patch?: string;
  failed?: PatchFailure;
  selectedLines?: SelectedLineRange | null;
  options: PatchDiffProps<ReactNode, undefined>["options"];
}) {
  // The diff's header slot is a plain block, so the row is laid out here.
  const trailing = (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {header}
      {headerActions}
    </span>
  );

  return patch ? (
    <PatchDiff
      patch={patch}
      options={options}
      selectedLines={selectedLines}
      // the diff keeps its last annotations when handed none, so a file whose last one went away gets an empty list
      lineAnnotations={annotations ?? NO_ANNOTATIONS}
      renderAnnotation={(annotation) => annotation.metadata}
      renderHeaderMetadata={() => trailing}
    />
  ) : (
    <div className="flex flex-col gap-3 px-4 py-2.5">
      <div className="flex items-center gap-2">
        <span className="min-w-0 truncate font-mono text-xs">{file.path}</span>
        {trailing}
      </div>
      {file.submodule ? (
        <SubmoduleChange {...file.submodule} />
      ) : file.binary ? (
        <span className="text-xs text-muted-foreground">
          Binary file not shown
        </span>
      ) : patch === "" ? (
        <span className="text-xs text-muted-foreground">
          {ignoreWhitespace ? "Whitespace-only change" : "No changes to show"}
        </span>
      ) : failed === "moved" ? (
        <span className="text-xs text-muted-foreground">
          This pull request has changed. Reload the page to see the latest diff.
        </span>
      ) : failed === "limited" ? (
        <span className="text-xs text-muted-foreground">
          Too many requests. Reload the page in a minute to see this diff.
        </span>
      ) : failed ? (
        <span className="text-xs text-muted-foreground">
          Could not load this diff.
        </span>
      ) : (
        <Skeleton className="h-24 w-full" />
      )}
    </div>
  );
}

function SubmoduleChange({
  from,
  to,
}: {
  from: string | null;
  to: string | null;
}) {
  const short = (sha: string) => sha.slice(0, 7);

  return (
    <span className="font-mono text-xs text-muted-foreground">
      Subproject commit{" "}
      {from && to
        ? `${short(from)}…${short(to)}`
        : to
          ? `${short(to)} added`
          : from && `${short(from)} removed`}
    </span>
  );
}
