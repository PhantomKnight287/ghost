import {
  environmentManager,
  MutationCache,
  QueryClient,
} from "@tanstack/react-query";

/** What better-auth-ui names its mutations that change who is signed in. */
const ACCOUNT_CHANGES = new Set([
  "signIn",
  "signUp",
  "signOut",
  "revokeSessions",
  "deleteUser",
  // A passkey picked from the browser's own suggestions signs in too.
  "passkey/autoFill",
]);

export function makeQueryClient() {
  const client: QueryClient = new QueryClient({
    // Signing in or out does not reload the page, so what one account could see must go before the next one looks. better-auth-ui looks after its own queries.
    mutationCache: new MutationCache({
      onSuccess: (_data, _variables, _context, mutation) => {
        const [scope, action, detail] = mutation.options.mutationKey ?? [];
        if (
          scope === "auth" &&
          (ACCOUNT_CHANGES.has(String(action)) ||
            ACCOUNT_CHANGES.has(`${action}/${detail}`))
        )
          client.removeQueries({
            predicate: ({ queryKey }) => queryKey[0] !== "auth",
          });
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 5000,
      },
    },
  });
  return client;
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient() {
  if (environmentManager.isServer()) {
    return makeQueryClient();
  }

  browserQueryClient ??= makeQueryClient();

  return browserQueryClient;
}
