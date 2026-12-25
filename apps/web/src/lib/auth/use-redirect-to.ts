"use client";

import { getSafeRedirectTo } from "@better-auth-ui/core";
import { useSearchParams } from "next/navigation";

import { SITE_URL } from "@/lib/env";

export const DEFAULT_REDIRECT = "/dashboard";

/** Where signing in leads: the page's own `?redirectTo=`, never off this site. `useAuth().redirectTo` reads `window.location` while rendering, which after a client-side redirect to sign-in is still the previous page's address, so it loses the destination. */
export function useRedirectTo() {
  const requested = useSearchParams().get("redirectTo");
  return requested ? getSafeRedirectTo(requested, SITE_URL) : DEFAULT_REDIRECT;
}
