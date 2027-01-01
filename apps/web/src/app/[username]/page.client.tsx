"use client";

import { useRef, type ReactNode } from "react";
import { useDebouncer } from "@tanstack/react-pacer";
import Form from "next/form";
import { Plus, Search } from "lucide-react";
import { parseAsString, useQueryState } from "nuqs";

import { UrlFilters } from "@/components/filters/url-filters";
import { NewRepositoryDialog } from "@/components/repositories/new-repository-dialog";
import { RepositoryCard } from "@/components/repository-card";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import type { components } from "@/lib/api/v1";
import {
  languageMenu,
  REPOSITORY_SORT,
  type REPOSITORY_TYPES,
  type repositoryFilters,
  TYPE_FILTER,
  VISIBILITY_FILTER,
} from "@/lib/url-filters";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";

type ListedRepository = components["schemas"]["RepositorySearchResultDTO"];

export type RepositoryListFilters = ReturnType<typeof repositoryFilters> & {
  type?: (typeof REPOSITORY_TYPES)[number];
};

export function ProfileTabs({
  username,
  isViewer,
  owners,
  repositories,
  languages,
  signedIn,
  query,
  filters,
  pagination,
  overview,
  extraTabs = [],
}: {
  username: string;
  isViewer: boolean;
  owners: string[];
  repositories: ListedRepository[];
  /** What the list can be narrowed to. */
  languages: string[];
  /** A private repository here may be shared with anyone who is. */
  signedIn: boolean;
  query: string;
  filters: RepositoryListFilters;
  /** Rendered on the server from the page's cursor. */
  pagination: ReactNode;
  /** Rendered on the server: the profile README, or its empty state. */
  overview: ReactNode;
  /** After Repositories: a user's organizations, or an organization's people and teams. */
  extraTabs?: { value: string; label: string; content: ReactNode }[];
}) {
  const filter = useRef<HTMLFormElement>(null);
  const submitFilter = useDebouncer(() => filter.current?.requestSubmit(), {
    wait: 300,
  });

  const isNarrowed = Boolean(
    query || filters.type || filters.language || filters.visibility,
  );

  // The tab lives in the URL, so a reload or a shared link opens the same tab.
  const [tab, setTab] = useQueryState(
    "tab",
    parseAsString.withDefault("overview").withOptions({ history: "replace" }),
  );

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList
        variant="line"
        className="w-full justify-start overflow-x-auto rounded-none border-b group-data-horizontal/tabs:h-10"
      >
        <TabsTrigger
          className="flex-none px-3 font-normal group-data-horizontal/tabs:after:bottom-0 data-active:font-medium"
          value="overview"
        >
          Overview
        </TabsTrigger>
        <TabsTrigger
          className="flex-none px-3 font-normal group-data-horizontal/tabs:after:bottom-0 data-active:font-medium"
          value="repositories"
        >
          Repositories
        </TabsTrigger>
        {extraTabs.map(({ value, label }) => (
          <TabsTrigger
            key={value}
            className="flex-none px-3 font-normal group-data-horizontal/tabs:after:bottom-0 data-active:font-medium"
            value={value}
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="overview" className="flex flex-col gap-6 pt-6">
        {overview}
      </TabsContent>

      <TabsContent value="repositories" className="flex flex-col gap-4 pt-6">
        <div className="flex flex-wrap items-center gap-2">
          {/* Submitting drops the cursor, so a new filter always starts from the first page. */}
          <Form
            ref={filter}
            action={`/${username}`}
            replace
            scroll={false}
            className="flex-1"
          >
            {Object.entries({ tab: "repositories", ...filters }).map(
              ([name, value]) =>
                value && (
                  <input key={name} type="hidden" name={name} value={value} />
                ),
            )}
            <InputGroup>
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                name="q"
                placeholder="Find a repository"
                aria-label="Find a repository"
                defaultValue={query}
                onChange={() => submitFilter.maybeExecute()}
              />
            </InputGroup>
          </Form>

          {isViewer && (
            <NewRepositoryDialog owners={owners} defaultOwner={username}>
              <Button>
                <Plus data-icon="inline-start" />
                New repository
              </Button>
            </NewRepositoryDialog>
          )}
        </div>

        <UrlFilters
          filters={[
            TYPE_FILTER,
            languageMenu(languages),
            ...(signedIn ? [VISIBILITY_FILTER] : []),
          ]}
          sort={REPOSITORY_SORT}
        />

        {repositories.length > 0 ? (
          <div className="flex flex-col border-t">
            {repositories.map((repository) => (
              <RepositoryCard key={repository.id} repository={repository} />
            ))}
          </div>
        ) : (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyTitle>
                {isNarrowed
                  ? "No matching repositories"
                  : "No repositories yet"}
              </EmptyTitle>
              <EmptyDescription>
                {isNarrowed
                  ? "Try a different search term, or clear the filters."
                  : isViewer
                    ? "Create your first repository to start tracking a project."
                    : `${username} hasn't published any repositories.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}

        {pagination}
      </TabsContent>

      {extraTabs.map(({ value, content }) => (
        <TabsContent key={value} value={value} className="pt-6">
          {content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
