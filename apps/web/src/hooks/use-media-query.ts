import { useSyncExternalStore } from "react";

/** Whether the query matches; false on the server and until hydrated, so ask for the narrow case and desktop is what renders first. */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
