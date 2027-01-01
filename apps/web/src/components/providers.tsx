"use client";

import { Databuddy } from "@databuddy/sdk/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ThemeProvider } from "next-themes";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import type { ReactNode } from "react";

import { Link } from "@/components/link";
import { AuthProvider } from "@/components/auth/auth-provider";
import { ThemeEffects } from "@/components/theme-effects";
import { apiKeyPlugin } from "@/lib/auth/api-key-plugin";
import { avatar } from "@/lib/auth/avatar";
import { deviceAuthorizationPlugin } from "@/lib/auth/device-authorization-plugin";
import { organizationPlugin } from "@/lib/auth/organization-plugin";
import { passkeyPlugin } from "@/lib/auth/passkey-plugin";
import { twoFactorPlugin } from "@/lib/auth/two-factor-plugin";
import { usernamePlugin } from "@/lib/auth/username-plugin";
import { DEFAULT_REDIRECT } from "@/lib/auth/use-redirect-to";
import { authClient } from "@/lib/auth-client";
import { DATABUDDY_CLIENT_ID, GITHUB_SIGN_IN, SITE_URL } from "@/lib/env";
import { organizationRoleLabels } from "@/lib/organization-role";
import { getQueryClient } from "@/lib/query-client";
import { APP_THEME_IDS } from "@/lib/themes";

/** Shown before an organization's URL name, the first part of every address under it. */
const ORGANIZATION_URL_PREFIX = `${new URL(SITE_URL).host}/`;

export function Providers({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = getQueryClient();

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
      themes={APP_THEME_IDS}
    >
      <ThemeEffects />
      {DATABUDDY_CLIENT_ID ? (
        <Databuddy
          clientId={DATABUDDY_CLIENT_ID}
          trackWebVitals={true}
          trackErrors
          trackInteractions
          trackOutgoingLinks
          trackHashChanges
          trackAttributes
        />
      ) : null}
      <QueryClientProvider client={queryClient}>
        <AuthProvider
          authClient={authClient}
          avatar={avatar}
          // Callback URLs go to the API, which resolves a relative one against its own origin.
          baseURL={SITE_URL}
          redirectTo={DEFAULT_REDIRECT}
          socialProviders={GITHUB_SIGN_IN ? ["github"] : undefined}
          plugins={[
            usernamePlugin({ isUsernameAvailable: true }),
            apiKeyPlugin(),
            organizationPlugin({
              creatorRole: "owner",
              roles: organizationRoleLabels,
              teams: true,
              slugPrefix: ORGANIZATION_URL_PREFIX,
              localization: { slug: "URL name" },
            }),
            deviceAuthorizationPlugin(),
            passkeyPlugin(),
            twoFactorPlugin(),
          ]}
          navigate={({ to, replace }) =>
            replace ? router.replace(to) : router.push(to)
          }
          Link={Link}
        >
          <NuqsAdapter>{children}</NuqsAdapter>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
