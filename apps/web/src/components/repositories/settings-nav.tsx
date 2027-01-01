"use client";

import {
  AppWindow,
  Bell,
  Bot,
  Briefcase,
  HardDrive,
  KeyRound,
  KeySquare,
  Settings,
  Shield,
  ShieldCheck,
  ShieldHalf,
  User2,
  UserRound,
  Users,
  UsersRound,
  Webhook,
} from "lucide-react";
import { Fragment } from "react";
import { usePathname } from "next/navigation";

import { Link } from "@/components/link";
import { useScrollToCurrent } from "@/lib/use-scroll-to-current";
import { cn } from "@/lib/utils";

// Icons are components, which cannot cross from a server layout; the layout names one instead.
const icons = {
  settings: Settings,
  users: Users,
  teams: UsersRound,
  outside: UserRound,
  webhooks: Webhook,
  rules: ShieldHalf,
  storage: HardDrive,
  account: User2,
  notifications: Bell,
  security: Shield,
  keys: KeyRound,
  tokens: KeySquare,
  organizations: Briefcase,
  oauthApps: AppWindow,
  apps: Bot,
  authorizedApps: ShieldCheck,
};

export type SettingsLink = {
  href: string;
  label: string;
  icon: keyof typeof icons;
  /** A heading shown above this link on wide screens, starting a group. */
  group?: string;
};

export function SettingsNav({
  label,
  links,
}: {
  /** What the settings are for, for screen readers. */
  label: string;
  links: SettingsLink[];
}) {
  const pathname = decodeURIComponent(usePathname());
  const nav = useScrollToCurrent(pathname);

  return (
    <nav
      ref={nav}
      aria-label={label}
      // The faded edge says there is more to scroll to; the padding keeps the last link clear of it.
      className="-mx-1 flex gap-1 overflow-x-auto max-md:mask-r-from-[calc(100%-2.5rem)] max-md:pr-10 md:mx-0 md:flex-col"
    >
      {links.map(({ href, label, icon, group }) => {
        const Icon = icons[icon];
        // A nested page, such as one webhook, lights up its section; the first link is the parent of every section.
        const active =
          pathname === href ||
          (href !== links[0]?.href && pathname.startsWith(`${href}/`));
        return (
          <Fragment key={href}>
            {group && (
              <p className="mt-4 hidden px-3 pb-1 text-xs font-medium text-muted-foreground md:block">
                {group}
              </p>
            )}
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 whitespace-nowrap rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                active && "bg-muted font-medium text-foreground",
              )}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          </Fragment>
        );
      })}
    </nav>
  );
}
