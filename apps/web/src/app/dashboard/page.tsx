"use client";

import { useDebouncedValue } from "@tanstack/react-pacer";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { BookMarked, GitBranch, Plus, Search, Users } from "lucide-react";

import { Link } from "@/components/link";
import { AppHeader } from "@/components/app-header";
import { CreateOrganizationDialog } from "@/components/auth/organization/create-organization-dialog";
import { Invitations } from "./invitations";
import { ReviewRequests } from "./review-requests";
import { NewRepositoryDialog } from "@/components/repositories/new-repository-dialog";
import type { Repository } from "@/components/repository-card";
import { useAuthenticate } from "@/lib/auth/use-authenticate";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { apiClient, unwrap } from "@/lib/api/client";
import { authClient } from "@/lib/auth-client";
import { StartCard } from "./start-card";
import { RepositoryRow, RepositoryRowSkeleton } from "./repository-row";

const ALL = "all";

export default function DashboardPage() {
  const { data } = useAuthenticate(authClient);
  const username = data?.user.username ?? "";
  const owners = username ? [username] : [];
  const [q, setQ] = useState("");
  const [creatingOrganization, setCreatingOrganization] = useState(false);
  // One request once typing pauses, not one per keystroke.
  const [search] = useDebouncedValue(q.trim(), { wait: 300 });
  // Whose repositories the sidebar shows: everything, or one account's, the way GitHub's context switcher narrows the dashboard.
  const [context, setContext] = useState(ALL);

  const { data: organizations = [] } = useQuery({
    queryKey: ["my-organizations", "all"],
    enabled: Boolean(username),
    queryFn: async () => {
      const data = await unwrap(apiClient.GET("/api/organizations"));
      return data.organizations;
    },
  });

  // Owned and shared alike, most recently pushed first.
  const {
    data: repositories = [],
    isPending,
    error,
    refetch,
  } = useQuery({
    queryKey: ["viewer-repositories", search, context],
    enabled: Boolean(username),
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Repository[]> => {
      const scoped = [context === ALL ? "" : `org:${context}`, search]
        .filter(Boolean)
        .join(" ");
      const data = await unwrap(
        apiClient.GET("/api/repositories", {
          params: { query: { q: scoped || undefined, limit: 50 } },
        }),
      );
      return data.repositories;
    },
  });

  const { data: github } = useQuery({
    queryKey: ["github-import"],
    queryFn: () => unwrap(apiClient.GET("/api/imports/github")),
  });

  return (
    <div className="flex min-h-full flex-col">
      <AppHeader username={username} />

      <main className="mx-auto grid w-full max-w-6xl flex-1 grid-cols-[minmax(0,1fr)] gap-8 px-4 py-8 md:px-6 lg:grid-cols-[300px_minmax(0,1fr)]">
        <aside className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Repositories</h2>
            <NewRepositoryDialog owners={owners} defaultOwner={username}>
              <Button size="sm" variant="outline">
                <Plus data-icon="inline-start" />
                New
              </Button>
            </NewRepositoryDialog>
          </div>

          {organizations.length > 0 && (
            <Select value={context} onValueChange={setContext}>
              <SelectTrigger aria-label="Whose repositories" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All repositories</SelectItem>
                <SelectItem value={username}>{username}</SelectItem>
                {organizations.map((organization) => (
                  <SelectItem key={organization.slug} value={organization.slug}>
                    {organization.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <InputGroup>
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              placeholder="Find a repository"
              aria-label="Find a repository"
              value={q}
              onChange={(event) => setQ(event.target.value)}
            />
          </InputGroup>

          {repositories.length > 0 ? (
            <ul className="-mx-2 flex flex-col">
              {repositories.map((repository) => (
                <li key={`${repository.owner}/${repository.slug}`}>
                  <RepositoryRow repository={repository} />
                </li>
              ))}
            </ul>
          ) : isPending ? (
            <ul className="-mx-2 flex flex-col">
              {[0, 1, 2, 3].map((row) => (
                <li key={row}>
                  <RepositoryRowSkeleton />
                </li>
              ))}
            </ul>
          ) : error ? (
            <div className="flex flex-col items-start gap-2 text-sm text-muted-foreground">
              <p>Your repositories could not be loaded: {error.message}.</p>
              <Button size="sm" variant="outline" onClick={() => refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {search || context !== ALL
                ? "No repositories match."
                : "Repositories you create or are invited to show up here."}
            </p>
          )}

          <Separator />

          <Link
            href={`/${username}`}
            className="text-sm text-primary hover:underline"
          >
            View your profile
          </Link>
        </aside>

        <section className="flex min-w-0 flex-col gap-6">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">
              {data?.user ? `Hello, ${data.user.name || username}` : "Hello"}
            </h1>
            <p className="text-muted-foreground">
              Start a repository, or pick up where you left off.
            </p>
          </div>

          <Invitations />

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <NewRepositoryDialog owners={owners} defaultOwner={username}>
              <StartCard
                icon={<BookMarked className="size-5" />}
                title="Create a repository"
                description="Start a project here, or push one you already have."
              />
            </NewRepositoryDialog>
            {/* Shown until the instance says it has no GitHub import, so the cards do not shift on every load. */}
            {github?.enabled !== false && (
              <NewRepositoryDialog
                owners={owners}
                defaultOwner={username}
                importing
              >
                <StartCard
                  icon={<GitBranch className="size-5" />}
                  title="Import from GitHub"
                  description="Copy a repository with its issues and pull requests."
                />
              </NewRepositoryDialog>
            )}
            <StartCard
              icon={<Users className="size-5" />}
              title="Start an organization"
              description="Share repositories across a team."
              onClick={() => setCreatingOrganization(true)}
            />
            <CreateOrganizationDialog
              open={creatingOrganization}
              onOpenChange={setCreatingOrganization}
            />
          </div>

          <ReviewRequests />
        </section>
      </main>
    </div>
  );
}
