"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionClient } from "@/lib/action-client";
import { callApi } from "@/lib/api/server";

import { stackCandidates } from "./common";

const repository = z.object({ username: z.string(), repo: z.string() });
const numbers = z.array(z.number().int().min(1)).min(1);

/** A stack's number is its own; the numbers a request or a stack takes are pull request numbers, bottom first. */
const stackTarget = repository.extend({ stackNumber: z.number().int().min(1) });

const refresh = (username: string, repo: string) =>
  revalidatePath(`/${username}/${repo}`, "layout");

export const createStack = actionClient
  .inputSchema(repository.extend({ numbers }))
  .action(async ({ parsedInput: { username, repo, numbers } }) => {
    const stack = await callApi((client) =>
      client.POST("/api/repositories/{username}/{repo}/stacks", {
        params: { path: { username, repo } },
        body: { numbers },
      }),
    );
    refresh(username, repo);
    return stack;
  });

export const addToStack = actionClient
  .inputSchema(stackTarget.extend({ numbers }))
  .action(async ({ parsedInput: { username, repo, stackNumber, numbers } }) => {
    const stack = await callApi((client) =>
      client.POST("/api/repositories/{username}/{repo}/stacks/{number}/add", {
        params: { path: { username, repo, number: stackNumber } },
        body: { numbers },
      }),
    );
    refresh(username, repo);
    return stack;
  });

export const unstack = actionClient
  .inputSchema(stackTarget)
  .action(async ({ parsedInput: { username, repo, stackNumber } }) => {
    await callApi((client) =>
      client.POST(
        "/api/repositories/{username}/{repo}/stacks/{number}/unstack",
        { params: { path: { username, repo, number: stackNumber } } },
      ),
    );
    refresh(username, repo);
  });

/** The open requests that could go on top of a stack, read when its menu opens, so a page that never opens it never asks. */
export const listStackCandidates = actionClient
  .inputSchema(stackTarget)
  .action(async ({ parsedInput: { username, repo, stackNumber } }) => {
    const [stack, pulls] = await Promise.all([
      callApi((client) =>
        client.GET("/api/repositories/{username}/{repo}/stacks/{number}", {
          params: { path: { username, repo, number: stackNumber } },
        }),
      ),
      callApi((client) =>
        client.GET("/api/repositories/{username}/{repo}/pulls", {
          params: {
            path: { username, repo },
            query: { state: "open", limit: 100 },
          },
        }),
      ),
    ]);
    const top = stack.entries.at(-1);
    if (!top || !stack.open) return [];
    // A stack lives in one repository, so its top request's head and base are both here.
    const here = (ref: string) => ({ ref, username, slug: repo });
    return stackCandidates(pulls.pullRequests, {
      top: top.headRef,
      stackBase: stack.baseRef,
      current: {
        number: top.number,
        head: here(top.headRef),
        base: here(top.baseRef),
      },
    });
  });
