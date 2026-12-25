"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { NewRepositoryDialog } from "./new-repository-dialog";

/** Reopens the import someone left to connect GitHub, on the page they left it from. `GitHubSourceField` puts `import` and `owner` in the address it returns to, and the API adds `error` when connecting failed. */
export function ResumedImport({ username }: { username: string }) {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  if (!username || params.get("import") !== "github") return null;

  const owner = params.get("owner") || username;

  return (
    <NewRepositoryDialog
      owners={[username, owner]}
      defaultOwner={owner}
      importing
      importError={
        params.has("error")
          ? "GitHub could not be connected. Try again, or create an empty repository and push to it."
          : undefined
      }
      defaultOpen
      onOpenChange={(open) => {
        if (open) return;
        const rest = new URLSearchParams(params);
        for (const key of ["import", "owner", "error", "error_description"])
          rest.delete(key);
        router.replace(rest.size > 0 ? `${pathname}?${rest}` : pathname, {
          scroll: false,
        });
      }}
    />
  );
}
