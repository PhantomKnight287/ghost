import type { Metadata } from "next";

import { CursorPagination } from "@/components/cursor-pagination";
import { UrlFilters } from "@/components/filters/url-filters";
import { notificationReasons } from "@/components/notifications/common";
import { TabLink } from "@/components/tab-link";
import { createServerClient } from "@/lib/api/server";
import { filterHref, firstOf, oneOf } from "@/lib/url-filters";

import { MarkAllReadButton } from "./mark-all-read-button";
import { NotificationItem } from "./notification-item";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";

export const metadata: Metadata = { title: "Notifications" };

export default async function NotificationsPage({
  searchParams,
}: PageProps<"/notifications">) {
  const params = await searchParams;
  const { filter, cursor } = params;
  const all = filter === "all";
  const pageCursor = typeof cursor === "string" ? cursor : undefined;

  const repository = firstOf(params.repository);
  const narrowed = {
    // Anything else would be refused.
    repository:
      repository &&
      repository.length <= 200 &&
      /^[^\s/]+\/[^\s/]+$/.test(repository)
        ? repository
        : undefined,
    reason: oneOf(params.reason, notificationReasons),
  };
  const isNarrowed = Boolean(narrowed.repository ?? narrowed.reason);
  const kept = Object.entries(narrowed).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );

  const client = await createServerClient();
  const { data } = await client.GET("/api/notifications", {
    params: { query: { ...narrowed, unread: !all, cursor: pageCursor } },
  });
  // signed out: the layout is already on its way to sign-in
  if (!data) return null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2 border-b">
        <h1 className="mr-4 pb-2 text-xl font-semibold">Notifications</h1>
        <nav className="-mb-px flex gap-1">
          <TabLink href={filterHref("/notifications", kept, {})} active={!all}>
            Unread
          </TabLink>
          <TabLink
            href={filterHref("/notifications", kept, { filter: "all" })}
            active={all}
          >
            All
          </TabLink>
        </nav>
        {data.notifications.some((notification) => notification.unread) && (
          <MarkAllReadButton filter={narrowed} />
        )}
      </div>

      <UrlFilters
        filters={[
          {
            name: "repository",
            label: "Repository",
            searchable: true,
            options: data.repositories.map(({ name, count }) => ({
              text: name,
              label: name,
              hint: String(count),
            })),
          },
          {
            name: "reason",
            label: "Reason",
            options: [
              { text: "review_requested", label: "Review requested" },
              { text: "mentioned", label: "Mentioned" },
              { text: "assigned", label: "Assigned" },
              { text: "participating", label: "Participating" },
            ],
          },
        ]}
      />

      {data.notifications.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>
              {isNarrowed
                ? "No matching notifications"
                : all
                  ? "No notifications yet"
                  : "You are all caught up"}
            </EmptyTitle>
            <EmptyDescription>
              {isNarrowed
                ? "Clear the filters to see the rest."
                : "Mentions, assignments and activity on what you follow show up here."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="divide-y rounded-lg border">
          {data.notifications.map((notification) => (
            <NotificationItem
              key={notification.id}
              notification={notification}
            />
          ))}
        </ul>
      )}

      <CursorPagination
        pathname="/notifications"
        params={{ filter: all ? "all" : undefined, ...narrowed }}
        cursor={pageCursor}
        nextCursor={data.nextCursor}
      />
    </div>
  );
}
