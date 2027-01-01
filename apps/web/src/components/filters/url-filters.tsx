"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useOptimistic, useTransition } from "react";

import { ChoiceMenu } from "@/components/filters/choice-menu";
import { FilterFold } from "@/components/filters/filter-fold";
import { FilterMenu } from "@/components/filters/filter-menu";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { filterHref, type UrlFilter } from "@/lib/url-filters";

/** Menus that each keep their choice in one query parameter, so a filtered list can be linked to and reloaded. Choosing what is on turns it off. */
export function UrlFilters({
  filters,
  sort,
}: {
  filters: UrlFilter[];
  /** The order, whose first option is the default and leaves the URL alone. */
  sort?: UrlFilter;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const current = useSearchParams().toString();
  // What was asked for last, so that a second choice made before the first has loaded adds to it.
  const [query, setQuery] = useOptimistic(current);
  const [isPending, startTransition] = useTransition();
  const params = new URLSearchParams(query);

  const show = (changes: Record<string, string | null>) =>
    startTransition(() => {
      const href = filterHref(pathname, params, changes);
      setQuery(href.split("?")[1] ?? "");
      router.push(href, { scroll: false });
    });
  /** A menu of fixed choices passes over any other value, as the page does. */
  const valueOf = ({ name, options, searchable }: UrlFilter) => {
    const value = params.get(name) || null;
    return searchable || options.some(({ text }) => text === value)
      ? value
      : null;
  };
  const on = filters.filter((filter) => valueOf(filter) !== null);
  const order = sort && (params.get(sort.name) ?? sort.options[0]!.text);

  return (
    <div
      aria-busy={isPending}
      className="flex flex-wrap items-center gap-1 aria-busy:opacity-60"
    >
      <FilterFold active={on.length}>
        {on.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              show(Object.fromEntries(on.map(({ name }) => [name, null])))
            }
          >
            Clear filters
          </Button>
        )}
        {filters.map((filter) => {
          const { name, label, options, searchable } = filter;
          const value = valueOf(filter);
          const isSame = (text: string) =>
            text.toLowerCase() === value?.toLowerCase();
          const option = options.find(({ text }) => isSame(text));
          const shown = value ? `${label}: ${option?.label ?? value}` : label;
          const choose = (text: string) =>
            show({ [name]: isSame(text) ? null : text });

          if (!searchable)
            return (
              <ChoiceMenu
                key={name}
                label={shown}
                isOn={value !== null}
                options={options}
                chosen={option?.text ?? null}
                onChoose={choose}
              />
            );
          return (
            <FilterMenu key={name} label={shown} isOn={value !== null}>
              {(close) => (
                <Command>
                  <CommandInput placeholder={`Find a ${label.toLowerCase()}`} />
                  <CommandList>
                    <CommandEmpty>Nothing by that name.</CommandEmpty>
                    {options.map((option) => (
                      <CommandItem
                        key={option.text}
                        value={option.text}
                        checked={isSame(option.text)}
                        onSelect={() => {
                          close();
                          choose(option.text);
                        }}
                      >
                        <span className="min-w-0 truncate">{option.label}</span>
                        {option.hint && (
                          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                            {option.hint}
                          </span>
                        )}
                      </CommandItem>
                    ))}
                  </CommandList>
                </Command>
              )}
            </FilterMenu>
          );
        })}
        {sort && (
          <ChoiceMenu
            label={
              sort.options.find(({ text }) => text === order)?.label ??
              sort.label
            }
            isOn={false}
            options={sort.options}
            chosen={order ?? null}
            onChoose={(text) =>
              show({
                // The other way round meant the order it was chosen with.
                direction: null,
                [sort.name]: text === sort.options[0]!.text ? null : text,
              })
            }
          />
        )}
      </FilterFold>
    </div>
  );
}
