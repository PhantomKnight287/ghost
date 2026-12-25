"use client";

import { useEffect, useRef } from "react";

/** Brings the current link of a sideways-scrolling nav into view, so the page being read is never the one hidden off its edge. `current` says when it changed. */
export function useScrollToCurrent(current: string) {
  const nav = useRef<HTMLElement>(null);

  useEffect(() => {
    const link = nav.current?.querySelector('[aria-current="page"]');
    if (!nav.current || !link) return;
    const outer = nav.current.getBoundingClientRect();
    const inner = link.getBoundingClientRect();
    // Not `scrollIntoView`, which would scroll the page too.
    nav.current.scrollLeft +=
      inner.left - outer.left - (outer.width - inner.width) / 2;
  }, [current]);

  return nav;
}
