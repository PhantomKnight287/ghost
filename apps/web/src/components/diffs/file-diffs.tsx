"use client";

import { Virtualizer } from "@pierre/diffs";
import {
  PatchDiff,
  type SelectedLineRange,
  VirtualizerContext,
} from "@pierre/diffs/react";
import { useEffect, useMemo, useRef, useState } from "react";

import { DiffsProvider } from "@/components/diffs/diffs-provider";
import { Skeleton } from "@/components/ui/skeleton";

import type { LazyFileDiffProps, LazyFileDiffsProps } from "@/types/diffs";

const diffTheme = { light: "pierre-light", dark: "pierre-dark" } as const;

export function FileDiffs({
  patchUrl,
  files,
  annotations,
  headers,
  onLineComment,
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
              annotations={annotations?.[file.path]}
              header={headers?.[file.path]}
              onLineComment={onLineComment}
              diffStyle={diffStyle}
              collapsed={collapsed?.[file.path]}
              headerActions={headerActions?.[file.path]}
              ignoreWhitespace={ignoreWhitespace}
              fileRef={fileRef?.(file.path)}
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
  diffStyle = "split",
  collapsed,
  headerActions,
  ignoreWhitespace,
  fileRef,
}: LazyFileDiffProps) {
  const container = useRef<HTMLElement | null>(null);
  const [patch, setPatch] = useState<string>();
  const [failed, setFailed] = useState(false);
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
        }),
      }) as const,
    [diffStyle, collapsed, onLineComment, file.path],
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

        const url = new URL(patchUrl);
        url.searchParams.set("path", file.path);
        if (ignoreWhitespace) url.searchParams.set("whitespace", "ignore");

        fetch(url, { credentials: "include", signal: controller.signal })
          .then((response) => {
            if (!response.ok) throw new Error(String(response.status));
            return response.text();
          })
          .then(setPatch)
          .catch(() => {
            if (!controller.signal.aborted) setFailed(true);
          });
      },
      { rootMargin: "800px 0px" },
    );

    observer.observe(node);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [patchUrl, file.path, patchless, ignoreWhitespace]);

  return (
    <div
      ref={(node) => {
        container.current = node;
        fileRef?.(node);
      }}
    >
      {patch ? (
        <PatchDiff
          patch={patch}
          options={options}
          lineAnnotations={annotations}
          renderAnnotation={(annotation) => annotation.metadata}
          renderHeaderMetadata={() => (
            <>
              {header}
              {headerActions}
            </>
          )}
        />
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border p-4">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-muted-foreground">
              {file.path}
            </span>
            {header}
            {headerActions}
          </div>
          {file.submodule ? (
            <SubmoduleChange {...file.submodule} />
          ) : file.binary ? (
            <span className="text-xs text-muted-foreground">
              Binary file not shown
            </span>
          ) : patch === "" ? (
            <span className="text-xs text-muted-foreground">
              Whitespace-only change
            </span>
          ) : failed ? (
            <span className="text-xs text-muted-foreground">
              Could not load this diff.
            </span>
          ) : (
            <Skeleton className="h-24 w-full" />
          )}
        </div>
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
