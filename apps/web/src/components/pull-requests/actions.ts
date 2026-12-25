"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionClient } from "@/lib/action-client";
import { z } from "zod";

import { callApi } from "@/lib/api/server";

import { createPullRequestSchema, mergeMethods } from "./common";

const target = z.object({
  username: z.string(),
  repo: z.string(),
  number: z.number(),
});

export const createPullRequest = actionClient
  .inputSchema(
    createPullRequestSchema.extend({
      username: z.string(),
      repo: z.string(),
      draft: z.boolean().optional(),
    }),
  )
  .action(
    async ({
      parsedInput: { username, repo, title, body, base, head, draft },
    }) => {
      const data = await callApi((client) =>
        client.POST("/api/repositories/{username}/{repo}/pulls", {
          params: { path: { username, repo } },
          body: { title, body, base, head, draft: draft ?? false },
        }),
      );

      redirect(`/${username}/${repo}/pull/${data.number}`);
    },
  );

export const mergePullRequest = actionClient
  .inputSchema(
    target.extend({
      title: z.string().optional(),
      message: z.string().optional(),
      method: z.enum(mergeMethods),
      bypassRules: z.boolean().optional(),
    }),
  )
  .action(
    async ({
      parsedInput: {
        username,
        repo,
        number,
        title,
        message,
        method,
        bypassRules,
      },
    }) => {
      const data = await callApi((client) =>
        client.POST(
          "/api/repositories/{username}/{repo}/pulls/{number}/merge",
          {
            params: { path: { username, repo, number } },
            body: { title, message, method, bypassRules },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`);
      return data;
    },
  );

export const closePullRequest = actionClient
  .inputSchema(target)
  .action(async ({ parsedInput: { username, repo, number } }) => {
    await callApi((client) =>
      client.PATCH("/api/repositories/{username}/{repo}/pulls/{number}/close", {
        params: { path: { username, repo, number } },
      }),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`);
  });

/** Marks a draft ready for review, or turns a request back into a draft. */
export const setDraft = actionClient
  .inputSchema(target.extend({ draft: z.boolean() }))
  .action(async ({ parsedInput: { username, repo, number, draft } }) => {
    await callApi((client) =>
      client.POST(
        draft
          ? "/api/repositories/{username}/{repo}/pulls/{number}/draft"
          : "/api/repositories/{username}/{repo}/pulls/{number}/ready",
        {
          params: { path: { username, repo, number } },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
  });

const lineComment = z.object({
  path: z.string().min(1),
  side: z.enum(["deletions", "additions"]),
  line: z.number().int().min(1),
  startSide: z.enum(["deletions", "additions"]).optional(),
  startLine: z.number().int().min(1).optional(),
  onCommit: z.string().optional(),
  body: z
    .string()
    .trim()
    .min(1, "Write a comment.")
    .max(20000, "Comments are limited to 20000 characters."),
});

const commentBody = z
  .string()
  .trim()
  .min(1, "Write a comment.")
  .max(20000, "Comments are limited to 20000 characters.");

/** Submits the viewer's pending review, if any, with the comments given here. */
export const submitReview = actionClient
  .inputSchema(
    target.extend({
      state: z.enum(["commented", "approved", "changes_requested"]),
      body: z
        .string()
        .max(20000, "Reviews are limited to 20000 characters.")
        .optional(),
      comments: z.array(lineComment).optional(),
    }),
  )
  .action(
    async ({
      parsedInput: { username, repo, number, state, body, comments },
    }) => {
      await callApi((client) =>
        client.POST(
          "/api/repositories/{username}/{repo}/pulls/{number}/reviews",
          {
            params: { path: { username, repo, number } },
            body: { state, body, comments },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const addPendingComment = actionClient
  .inputSchema(target.extend({ comment: lineComment }))
  .action(async ({ parsedInput: { username, repo, number, comment } }) => {
    await callApi((client) =>
      client.POST(
        "/api/repositories/{username}/{repo}/pulls/{number}/reviews/pending/comments",
        {
          params: { path: { username, repo, number } },
          body: comment,
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
  });

export const discardPendingReview = actionClient
  .inputSchema(target)
  .action(async ({ parsedInput: { username, repo, number } }) => {
    await callApi((client) =>
      client.DELETE(
        "/api/repositories/{username}/{repo}/pulls/{number}/reviews/pending",
        {
          params: { path: { username, repo, number } },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
  });

// No revalidatePath: the tab keeps its own viewed state, and a refresh would refetch every file's diff.
export const markFileViewed = actionClient
  .inputSchema(target.extend({ path: z.string(), blobs: z.string() }))
  .action(async ({ parsedInput: { username, repo, number, path, blobs } }) => {
    await callApi((client) =>
      client.PUT(
        "/api/repositories/{username}/{repo}/pulls/{number}/viewed-files",
        {
          params: { path: { username, repo, number } },
          body: { path, blobs },
        },
      ),
    );
  });

export const unmarkFileViewed = actionClient
  .inputSchema(target.extend({ path: z.string() }))
  .action(async ({ parsedInput: { username, repo, number, path } }) => {
    await callApi((client) =>
      client.DELETE(
        "/api/repositories/{username}/{repo}/pulls/{number}/viewed-files",
        {
          params: { path: { username, repo, number }, query: { path } },
        },
      ),
    );
  });

export const dismissReview = actionClient
  .inputSchema(
    target.extend({
      reviewId: z.string(),
      message: z
        .string()
        .trim()
        .min(1, "Say why the review is dismissed.")
        .max(1000, "Messages are limited to 1000 characters."),
    }),
  )
  .action(
    async ({ parsedInput: { username, repo, number, reviewId, message } }) => {
      await callApi((client) =>
        client.POST(
          "/api/repositories/{username}/{repo}/pulls/{number}/reviews/{reviewId}/dismiss",
          {
            params: { path: { username, repo, number, reviewId } },
            body: { message },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const applySuggestion = actionClient
  .inputSchema(target.extend({ commentId: z.string() }))
  .action(async ({ parsedInput: { username, repo, number, commentId } }) => {
    await callApi((client) =>
      client.POST(
        "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}/apply",
        {
          params: { path: { username, repo, number, commentId } },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
  });

export const replyToReviewComment = actionClient
  .inputSchema(target.extend({ commentId: z.string(), body: commentBody }))
  .action(
    async ({ parsedInput: { username, repo, number, commentId, body } }) => {
      await callApi((client) =>
        client.POST(
          "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}/replies",
          {
            params: { path: { username, repo, number, commentId } },
            body: { body },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const resolveReviewThread = actionClient
  .inputSchema(target.extend({ commentId: z.string(), resolved: z.boolean() }))
  .action(
    async ({
      parsedInput: { username, repo, number, commentId, resolved },
    }) => {
      const params = { path: { username, repo, number, commentId } };
      await callApi((client) =>
        resolved
          ? client.POST(
              "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}/resolve",
              { params },
            )
          : client.POST(
              "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}/unresolve",
              { params },
            ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const updateReviewComment = actionClient
  .inputSchema(target.extend({ commentId: z.string(), body: commentBody }))
  .action(
    async ({ parsedInput: { username, repo, number, commentId, body } }) => {
      await callApi((client) =>
        client.PATCH(
          "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}",
          {
            params: { path: { username, repo, number, commentId } },
            body: { body },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const deleteReviewComment = actionClient
  .inputSchema(target.extend({ commentId: z.string() }))
  .action(async ({ parsedInput: { username, repo, number, commentId } }) => {
    await callApi((client) =>
      client.DELETE(
        "/api/repositories/{username}/{repo}/pulls/{number}/comments/{commentId}",
        {
          params: { path: { username, repo, number, commentId } },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
  });

/** A review's summary is edited like a comment, so its id travels as `commentId`. */
export const updateReviewSummary = actionClient
  .inputSchema(
    target.extend({
      commentId: z.string(),
      body: z.string().max(20000, "Reviews are limited to 20000 characters."),
    }),
  )
  .action(
    async ({ parsedInput: { username, repo, number, commentId, body } }) => {
      await callApi((client) =>
        client.PATCH(
          "/api/repositories/{username}/{repo}/pulls/{number}/reviews/{reviewId}",
          {
            params: { path: { username, repo, number, reviewId: commentId } },
            body: { body: body.trim() ? body : null },
          },
        ),
      );

      revalidatePath(`/${username}/${repo}/pull/${number}`, "layout");
    },
  );

export const updatePullRequest = actionClient
  .inputSchema(
    target.extend({
      title: z
        .string()
        .trim()
        .min(1, "Enter a title.")
        .max(200, "Titles are limited to 200 characters.")
        .optional(),
      body: z
        .string()
        .max(20000, "Descriptions are limited to 20000 characters.")
        .nullable()
        .optional(),
    }),
  )
  .action(async ({ parsedInput: { username, repo, number, title, body } }) => {
    await callApi((client) =>
      client.PATCH("/api/repositories/{username}/{repo}/pulls/{number}", {
        params: { path: { username, repo, number } },
        body: { title, body },
      }),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`);
  });

const reviewRequests = target.extend({
  users: z.array(z.string()).optional(),
  teams: z.array(z.string()).optional(),
});

/** Requests reviews from people and teams; asking someone who already reviewed is GitHub's re-request. */
export const requestReviewers = actionClient
  .inputSchema(reviewRequests)
  .action(async ({ parsedInput: { username, repo, number, users, teams } }) => {
    const data = await callApi((client) =>
      client.POST(
        "/api/repositories/{username}/{repo}/pulls/{number}/requested-reviewers",
        {
          params: { path: { username, repo, number } },
          body: { users, teams },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`);
    return data;
  });

export const removeReviewers = actionClient
  .inputSchema(reviewRequests)
  .action(async ({ parsedInput: { username, repo, number, users, teams } }) => {
    const data = await callApi((client) =>
      client.DELETE(
        "/api/repositories/{username}/{repo}/pulls/{number}/requested-reviewers",
        {
          params: { path: { username, repo, number } },
          body: { users, teams },
        },
      ),
    );

    revalidatePath(`/${username}/${repo}/pull/${number}`);
    return data;
  });
