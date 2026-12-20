"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionClient } from "@/lib/action-client";
import { callApi } from "@/lib/api/server";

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
