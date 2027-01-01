"use client";

import NextLink from "next/link";
import { type ComponentProps, useEffect, useRef, useState } from "react";

// Long enough that a pointer crossing a list on its way elsewhere asks for nothing.
const DWELL_MS = 80;

/** Next's link, loading its page ahead only once someone rests on it, focuses it or touches it. Next does so for every link in view, and each is a render on the server whose API calls count against the visitor: a list of issues cost seven times its own. */
export function Link({
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onTouchStart,
  ...props
}: ComponentProps<typeof NextLink>) {
  const [isWanted, setIsWanted] = useState(false);
  const dwell = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(dwell.current), []);

  return (
    <NextLink
      prefetch={isWanted ? null : false}
      {...props}
      onMouseEnter={(event) => {
        dwell.current = setTimeout(() => setIsWanted(true), DWELL_MS);
        onMouseEnter?.(event);
      }}
      onMouseLeave={(event) => {
        clearTimeout(dwell.current);
        onMouseLeave?.(event);
      }}
      onFocus={(event) => {
        // A click focuses too, and is already on its way.
        if (event.currentTarget.matches(":focus-visible")) setIsWanted(true);
        onFocus?.(event);
      }}
      onTouchStart={(event) => {
        setIsWanted(true);
        onTouchStart?.(event);
      }}
    />
  );
}
