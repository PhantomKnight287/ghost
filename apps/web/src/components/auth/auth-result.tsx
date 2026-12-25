"use client";

import {
  type AuthResult,
  getAuthResultMessage,
  parseAuthResult,
} from "@better-auth-ui/core";
import { useAuth, useSession } from "@better-auth-ui/react";
import { CircleCheckIcon, CircleXIcon, TriangleAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { DEFAULT_REDIRECT } from "@/lib/auth/use-redirect-to";
import { useIsHydrated } from "./use-is-hydrated";

type AuthResultProps = {
  className?: string;
  fallbackIntent: "danger" | "success";
};

function AuthResultView({ className, fallbackIntent }: AuthResultProps) {
  const { authClient, basePaths, localization, navigate, viewPaths } =
    useAuth();
  const { data: session } = useSession(authClient);
  const isHydrated = useIsHydrated();
  const result: AuthResult = parseAuthResult(
    isHydrated ? window.location.search : "",
    fallbackIntent,
  );

  const message = getAuthResultMessage(result, localization);
  // Connecting an account can fail for someone already signed in, who has nothing to sign in to.
  const staysSignedIn = Boolean(session) && result.action === "signIn";
  const action = (() => {
    if (staysSignedIn)
      return {
        label: localization.auth.callbackContinue,
        to: DEFAULT_REDIRECT,
      };
    switch (result.action) {
      case "accountSettings":
        return {
          label: localization.auth.callbackViewAccountSettings,
          to: `${basePaths.settings}/${viewPaths.settings.security}`,
        };
      case "continue":
        return {
          label: localization.auth.callbackContinue,
          to: result.redirectTo ?? "/",
        };
      case "forgotPassword":
        return {
          label: localization.auth.forgotPassword,
          to: `${basePaths.auth}/${viewPaths.auth.forgotPassword}`,
        };
      case "signUp":
        return {
          label: localization.auth.signUp,
          to: `${basePaths.auth}/${viewPaths.auth.signUp}`,
        };
      case "verifyEmail":
        return {
          label: localization.auth.verifyEmail,
          to: `${basePaths.auth}/${viewPaths.auth.verifyEmail}`,
        };
      default:
        return {
          label: localization.auth.signIn,
          to: `${basePaths.auth}/${viewPaths.auth.signIn}`,
        };
    }
  })();
  const Icon =
    result.intent === "success"
      ? CircleCheckIcon
      : result.intent === "warning"
        ? TriangleAlertIcon
        : CircleXIcon;

  return (
    <Card className={cn("w-full max-w-sm", className)}>
      <CardHeader className="justify-items-center text-center">
        <Icon
          aria-hidden="true"
          className={cn(
            "mb-1 size-10",
            result.intent === "success"
              ? "text-primary"
              : result.intent === "warning"
                ? "text-amber-600 dark:text-amber-400"
                : "text-destructive",
          )}
        />
        <CardTitle className="text-xl">{message.title}</CardTitle>
        <CardDescription>
          {staysSignedIn
            ? "You are still signed in. Go back to where you started and try again."
            : message.description}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button className="w-full" onClick={() => navigate({ to: action.to })}>
          {action.label}
        </Button>
      </CardContent>
    </Card>
  );
}

export function AuthCallback(props: Omit<AuthResultProps, "fallbackIntent">) {
  return <AuthResultView {...props} fallbackIntent="success" />;
}

export function AuthError(props: Omit<AuthResultProps, "fallbackIntent">) {
  return <AuthResultView {...props} fallbackIntent="danger" />;
}
