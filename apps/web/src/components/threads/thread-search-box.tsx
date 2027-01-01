"use client";

import { searchTokens } from "@ghost/issue-search";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { Fragment, useId, useRef, useState } from "react";

import { useThreadQuery } from "@/components/threads/use-thread-query";
import { Button } from "@/components/ui/button";
import { suggestUsers } from "@/lib/suggestions";
import {
  DEFAULT_THREAD_QUERY,
  suggest,
  type Suggestion,
  type ThreadKind,
  wordAt,
} from "@/lib/thread-search";
import { cn } from "@/lib/utils";

/** The list's whole query as text, its qualifiers coloured, completed as they are typed and run on Enter. */
export function ThreadSearchBox({
  username,
  repo,
  kind,
  query,
  labels,
}: {
  username: string;
  repo: string;
  kind: ThreadKind;
  query: string;
  labels: { name: string; color: string; description?: string | null }[];
}) {
  const { show, isPending } = useThreadQuery({ username, repo, kind, query });
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(query);
  const [shownQuery, setShownQuery] = useState(query);
  const [caret, setCaret] = useState(query.length);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<number>();

  // A menu or a link changed the query, so the text follows it.
  if (shownQuery !== query) {
    setShownQuery(query);
    setText(query);
    setCaret(query.length);
  }

  const word = wordAt(text, caret);
  const [person] = useDebouncedValue(word.typed, { wait: 200 });
  const { data: people = [] } = useQuery({
    queryKey: ["user-suggestions", username, repo, person],
    enabled: open && word.wantsPeople,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    queryFn: () => suggestUsers({ username, repo }, person),
  });
  const suggestions = open ? suggest(kind, word, { labels, people }) : [];
  // Half a value is never what was meant, so Enter finishes it; anywhere else Enter runs the query unless an entry was moved to.
  const active = picked ?? (word.key && word.typed ? 0 : -1);

  const run = (next: string) => {
    setOpen(false);
    show(next);
  };
  const take = (suggestion: Suggestion) => {
    const whole = !suggestion.text.endsWith(":");
    const before = `${text.slice(0, word.start)}${suggestion.text}${whole ? " " : ""}`;
    setText(before + text.slice(word.end).trimStart());
    setCaret(before.length);
    setPicked(undefined);
    requestAnimationFrame(() =>
      input.current?.setSelectionRange(before.length, before.length),
    );
  };

  return (
    <form
      role="search"
      action={`/${username}/${repo}/${kind}`}
      aria-busy={isPending}
      className="relative min-w-0 flex-1 max-sm:basis-full"
      onSubmit={(event) => {
        event.preventDefault();
        run(text);
      }}
    >
      <div className="flex h-8 items-center gap-1 rounded-lg border border-input pr-1 pl-2.5 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
        <div className="relative h-full min-w-0 flex-1 text-base md:text-sm">
          <div
            ref={mirror}
            aria-hidden
            className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre"
          >
            <span>
              {searchTokens(text).map(({ key, text: token, start }, i, all) => {
                const last = all[i - 1];
                const gap = text.slice(
                  last ? last.start + last.text.length : 0,
                  start,
                );
                const value = key === null ? 0 : key.length + 1;
                return (
                  <Fragment key={start}>
                    {gap}
                    {token.slice(0, value)}
                    <span
                      className={cn(
                        key !== null &&
                          "rounded-xs bg-accent text-accent-foreground",
                      )}
                    >
                      {token.slice(value)}
                    </span>
                  </Fragment>
                );
              })}
            </span>
          </div>
          <input
            ref={input}
            name="q"
            value={text}
            role="combobox"
            aria-label={
              kind === "issues" ? "Search issues" : "Search pull requests"
            }
            aria-expanded={suggestions.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={
              suggestions[active] ? `${listId}-${active}` : undefined
            }
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            maxLength={500}
            className="absolute inset-0 w-full bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/25"
            onChange={(event) => {
              setText(event.target.value);
              setCaret(
                event.target.selectionStart ?? event.target.value.length,
              );
              setPicked(undefined);
              setOpen(true);
            }}
            onSelect={(event) =>
              setCaret(event.currentTarget.selectionStart ?? text.length)
            }
            onScroll={(event) => {
              if (mirror.current)
                mirror.current.scrollLeft = event.currentTarget.scrollLeft;
            }}
            onClick={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
                if (suggestions.length === 0) return;
                const step = event.key === "ArrowDown" ? 1 : -1;
                setPicked(
                  active === -1 && step === -1
                    ? suggestions.length - 1
                    : (active + step + suggestions.length) % suggestions.length,
                );
              }
              if (event.key === "Enter" && suggestions[active]) {
                event.preventDefault();
                take(suggestions[active]);
              }
            }}
          />
        </div>
        {query !== DEFAULT_THREAD_QUERY[kind] && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Clear the search"
            onClick={() => run(DEFAULT_THREAD_QUERY[kind])}
          >
            <X />
          </Button>
        )}
        <Button
          type="submit"
          variant="ghost"
          size="icon-xs"
          aria-label="Search"
        >
          <Search />
        </Button>
      </div>

      <ul
        id={listId}
        role="listbox"
        aria-label="Suggestions"
        hidden={suggestions.length === 0}
        className="absolute top-full left-0 z-50 mt-1 max-h-80 w-80 max-w-full overflow-y-auto rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10"
      >
        {suggestions.map((suggestion, i) => (
          <li
            key={suggestion.text}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            ref={(node) => {
              if (i === picked) node?.scrollIntoView({ block: "nearest" });
            }}
            className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted aria-selected:bg-accent aria-selected:text-accent-foreground"
            // Keeps the focus, and so the list, where it is.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => take(suggestion)}
          >
            {suggestion.color && (
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: `#${suggestion.color}` }}
              />
            )}
            <span className="shrink-0">{suggestion.label}</span>
            <span className="ml-auto truncate text-xs text-muted-foreground">
              {suggestion.hint}
            </span>
          </li>
        ))}
      </ul>
    </form>
  );
}
