import { describe, expect, test } from "bun:test";
import type { QueryClient } from "@tanstack/react-query";

import { makeQueryClient } from "./query-client";

const run = (client: QueryClient, mutationKey: string[], fails = false) =>
  client
    .getMutationCache()
    .build(client, {
      mutationKey,
      mutationFn: async () => {
        if (fails) throw new Error("no");
      },
    })
    .execute(undefined)
    .catch(() => {});

/** A client holding a private title one account looked up, and better-auth-ui's session. */
function signedIn() {
  const client = makeQueryClient();
  client.setQueryData(["referenced-thread", "me/secret#1"], { title: "x" });
  client.setQueryData(["auth", "getSession"], { user: "me" });
  return client;
}

describe("a change of account", () => {
  test.each([
    [["auth", "signOut"]],
    [["auth", "signIn", "email"]],
    [["auth", "passkey", "autoFill"]],
  ])(
    "%p forgets what the last one could see, and leaves the session to better-auth-ui",
    async (key) => {
      const client = signedIn();
      await run(client, key);
      expect(
        client.getQueryData(["referenced-thread", "me/secret#1"]),
      ).toBeUndefined();
      expect(client.getQueryData(["auth", "getSession"])).toEqual({
        user: "me",
      });
    },
  );

  test("one that fails, or another mutation, forgets nothing", async () => {
    const client = signedIn();
    await run(client, ["auth", "signIn", "email"], true);
    await run(client, ["auth", "updateUser"]);
    await run(client, ["auth", "passkey", "addPasskey"]);
    expect(client.getQueryData(["referenced-thread", "me/secret#1"])).toEqual({
      title: "x",
    });
  });
});
