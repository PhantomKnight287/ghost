"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import { ChoiceMenu } from "@/components/filters/choice-menu";
import { FilterFold } from "@/components/filters/filter-fold";
import { FilterMenu } from "@/components/filters/filter-menu";
import { Link } from "@/components/link";
import { buttonVariants } from "@/components/ui/button";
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
  const params = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const show = (changes: Record<string, string | null>) =>
    startTransition(() =>
      router.push(filterHref(pathname, params, changes), { scroll: false }),
    );
  const on = filters.filter(({ name }) => params.get(name));
  const order = sort && (params.get(sort.name) ?? sort.options[0]!.text);

  return (
    <div
      aria-busy={isPending}
      className="flex flex-wrap items-center gap-1 aria-busy:opacity-60"
    >
      <FilterFold active={on.length}>
        {on.length > 0 && (
          <Link
            href={filterHref(
              pathname,
              params,
              Object.fromEntries(on.map(({ name }) => [name, null])),
            )}
            scroll={false}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Clear filters
          </Link>
        )}
        {filters.map(({ name, label, options, searchable }) => {
          const value = params.get(name);
          const isSame = (text: string) =>
            text.toLowerCase() === value?.toLowerCase();
          const current = options.find(({ text }) => isSame(text));
          const shown = value ? `${label}: ${current?.label ?? value}` : label;
          const choose = (text: string) =>
            show({ [name]: isSame(text) ? null : text });

          if (!searchable)
            return (
              <ChoiceMenu
                key={name}
                label={shown}
                isOn={value !== null}
                options={options}
                chosen={current?.text ?? null}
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
                [sort.name]: text === sort.options[0]!.text ? null : text,
              })
            }
          />
        )}
      </FilterFold>
    </div>
  );
}
