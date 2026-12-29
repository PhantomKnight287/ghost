import { CircleDot, GitPullRequest } from "lucide-react";
import { type RefObject, useLayoutEffect, useRef } from "react";

import { ProfileAvatar } from "@/components/users/profile-avatar";
import { UserName } from "@/components/users/user-link";
import {
  inWindow,
  measureCharacter,
  placeList,
  visibleArea,
} from "@/lib/caret-position";
import type { suggestIssues, suggestUsers } from "@/lib/suggestions";
import { cn } from "@/lib/utils";

export type Suggestion =
  | Awaited<ReturnType<typeof suggestUsers>>[number]
  | Awaited<ReturnType<typeof suggestIssues>>[number];

/** What completing to `suggestion` types after its `@` or `#`. */
export const completionOf = (suggestion: Suggestion) =>
  "username" in suggestion ? suggestion.username : String(suggestion.number);

/** What `@` or `#` can complete to, opened at the character that asked for it. */
export function SuggestionList({
  textarea,
  start,
  suggestions,
  highlighted,
  onHighlight,
  onChoose,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  /** Where the `@` or `#` is in the text. */
  start: number;
  suggestions: Suggestion[];
  highlighted: number;
  onHighlight: (index: number) => void;
  onChoose: (suggestion: Suggestion) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  // In the top layer, where nothing around the editor can clip it, such as the diff an inline comment sits in. A browser too old for it shows the list where it is.
  useLayoutEffect(() => list.current?.showPopover?.(), []);
  useLayoutEffect(() => {
    list.current?.children[highlighted]?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  // Every render, since typing moves the text and each answer changes the list's size.
  useLayoutEffect(() => {
    const text = textarea.current;
    if (!text) return;
    let character = measureCharacter(text, start);
    const place = () => {
      const element = list.current;
      if (!element) return;
      element.style.maxHeight = "";
      const { top, left, maxHeight } = placeList(
        inWindow(text, character),
        { width: element.offsetWidth, height: element.offsetHeight },
        visibleArea(),
      );
      element.style.top = `${top}px`;
      element.style.left = `${left}px`;
      element.style.maxHeight = `${maxHeight}px`;
    };
    // Only a new width wraps the text anew; scrolling moves it as it is.
    const remeasure = () => {
      character = measureCharacter(text, start);
      place();
    };
    place();
    // Captured, as the textarea's own scrolling does not bubble.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", remeasure);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", remeasure);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  });

  return (
    <ul
      ref={list}
      popover="manual"
      role="listbox"
      className="fixed inset-auto z-50 m-0 w-max max-w-[min(24rem,calc(100vw-1rem))] overflow-y-auto rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10"
    >
      {suggestions.map((suggestion, index) => (
        <li
          key={completionOf(suggestion)}
          role="option"
          aria-selected={index === highlighted}
          className={cn(
            "flex cursor-default items-center gap-2 rounded-md px-2 py-1",
            index === highlighted && "bg-accent text-accent-foreground",
          )}
          // Only when the mouse moves: the list opens at the caret, often under a pointer at rest, and must not take that for a choice.
          onMouseMove={({ movementX, movementY }) => {
            if (movementX || movementY) onHighlight(index);
          }}
          // before the textarea's blur closes the list
          onMouseDown={(event) => {
            event.preventDefault();
            onChoose(suggestion);
          }}
        >
          {"username" in suggestion ? (
            <>
              <ProfileAvatar
                name={suggestion.username}
                image={suggestion.image}
                className="size-5"
                fallbackClassName="text-[10px]"
              />
              <span className="flex items-center gap-1 font-medium">
                <UserName username={suggestion.username} />
              </span>
              <span className="truncate text-muted-foreground">
                {suggestion.name}
              </span>
            </>
          ) : (
            <>
              {suggestion.isPullRequest ? (
                <GitPullRequest className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <CircleDot className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="font-medium">#{suggestion.number}</span>
              <span className="truncate text-muted-foreground">
                {suggestion.title}
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
