import { createServerClient } from "@/lib/api/server";
import { NotificationSettingsForm } from "./notification-settings-form";
import { OrganizationAddresses } from "./organization-addresses";

export default async function NotificationSettingsPage() {
  const client = await createServerClient();
  const [settings, addresses, emails] = await Promise.all([
    client.GET("/api/notifications/settings"),
    client.GET("/api/notifications/settings/addresses"),
    client.GET("/api/emails"),
  ]);
  // signed out: the layout is already on its way to sign-in
  if (settings.response.status === 401) return null;
  if (!settings.data || !addresses.data || !emails.data)
    throw new Error("Failed to load your notification settings");

  return (
    <div className="flex flex-col gap-8">
      <NotificationSettingsForm settings={settings.data} />
      {addresses.data.addresses.length > 0 && (
        <OrganizationAddresses
          addresses={addresses.data.addresses}
          emails={emails.data.emails}
        />
      )}
    </div>
  );
}
