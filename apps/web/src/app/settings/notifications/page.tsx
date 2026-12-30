import { notFound } from "next/navigation";

import { createServerClient } from "@/lib/api/server";
import { NotificationSettings } from "./notification-settings";

export default async function NotificationSettingsPage() {
  const client = await createServerClient();
  const { data } = await client.GET("/api/notifications/settings");
  if (!data) notFound();

  return <NotificationSettings emailWatching={data.emailWatching} />;
}
