"use client";

import { Suspense, useState } from "react";
import { CircleUser, Ghost, Plus, Store } from "lucide-react";

import { Link } from "@/components/link";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { NewRepositoryDialog } from "@/components/repositories/new-repository-dialog";
import { ResumedImport } from "@/components/repositories/resumed-import";
import { HeaderSearch } from "@/components/search/header-search";
import { CustomThemeDialog, ThemeSubmenu } from "@/components/theme-picker";
import { UserButton } from "@/components/auth/user/user-button";
import { Button } from "@/components/ui/button";

export function AppHeader({
  username,
  repository,
}: {
  username: string;
  /** Set on a repository's pages, where the search looks there first. */
  repository?: { owner: string; slug: string; defaultBranch: string | null };
}) {
  const [customThemeOpen, setCustomThemeOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 border-b bg-background/80 backdrop-blur">
      <div className="mx-auto flex h-14 w-full max-w-[var(--page-width,72rem)] items-center gap-3 px-4 md:px-6">
        <Link
          href="/dashboard"
          className="flex items-center gap-2 font-semibold tracking-tight"
        >
          <Ghost className="size-5" />
          Ghost
        </Link>

        <div className="ml-auto flex items-center gap-2">
          <HeaderSearch repository={repository} />

          <NewRepositoryDialog
            owners={username ? [username] : []}
            defaultOwner={username}
          >
            {/* square on a phone, where the label is hidden and the Button's inline-start padding (which outranks a plain override) would push the icon off centre */}
            <Button
              size="sm"
              aria-label="New repository"
              className="max-sm:w-7 max-sm:px-0!"
            >
              <Plus data-icon="inline-start" />
              <span className="hidden sm:inline">New</span>
            </Button>
          </NewRepositoryDialog>

          {/* nothing takes its place while it waits: it shows only as a dialog over the page */}
          <Suspense>
            <ResumedImport username={username} />
          </Suspense>

          {username && <NotificationBell />}

          <UserButton
            size="icon"
            align="end"
            links={[
              {
                label: "Your profile",
                href: `/${username}`,
                icon: <CircleUser />,
                visibility: "authenticated",
              },
              { label: "Apps", href: "/apps", icon: <Store /> },
              <ThemeSubmenu
                key="theme"
                onCustomize={() => setCustomThemeOpen(true)}
              />,
            ]}
          />
        </div>
      </div>

      <CustomThemeDialog
        open={customThemeOpen}
        onOpenChange={setCustomThemeOpen}
      />
    </header>
  );
}
