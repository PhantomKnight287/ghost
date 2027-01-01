import { viewPaths } from "@better-auth-ui/core";
import { Ghost } from "lucide-react";
import { notFound } from "next/navigation";

import { Link } from "@/components/link";
import { Auth } from "@/components/auth/auth";
import { twoFactorPlugin } from "@/lib/auth/two-factor-plugin";

// The organization plugin adds the page an emailed invitation links to.
const validAuthPaths = new Set([
  ...Object.values(viewPaths.auth),
  ...Object.values(twoFactorPlugin().viewPaths?.auth ?? {}),
  "accept-invitation",
]);

export default async function AuthPage({ params }: PageProps<"/auth/[path]">) {
  const { path } = await params;

  if (!validAuthPaths.has(path)) {
    notFound();
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 p-4 md:p-6">
      <Link
        href="/"
        className="flex items-center gap-2 text-lg font-semibold tracking-tight"
      >
        <Ghost className="size-6" />
        Ghost
      </Link>
      <Auth path={path} />
    </div>
  );
}
