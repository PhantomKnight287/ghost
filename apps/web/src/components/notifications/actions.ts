"use server";

import { revalidatePath } from "next/cache";
import { actionClient } from "@/lib/action-client";
import { z } from "zod";

import { callApi } from "@/lib/api/server";

import {
  emailEvents,
  emailReasons,
  notificationReasons,
  watchActivities,
  watchLevels,
} from "./common";

const repository = z.object({ username: z.string(), repo: z.string() });

export const setNotificationUnread = actionClient
  .inputSchema(z.object({ id: z.string(), unread: z.boolean() }))
  .action(async ({ parsedInput: { id, unread } }) => {
    await callApi((client) =>
      client.PATCH("/api/notifications/{id}", {
        params: { path: { id } },
        body: { unread },
      }),
    );

    revalidatePath("/notifications");
  });

export const markAllNotificationsRead = actionClient
  .inputSchema(
    z.object({
      repository: z.string().optional(),
      reason: z.enum(notificationReasons).optional(),
    }),
  )
  .action(async ({ parsedInput: query }) => {
    await callApi((client) =>
      client.POST("/api/notifications/read", { params: { query } }),
    );

    revalidatePath("/notifications");
  });

export const setThreadSubscription = actionClient
  .inputSchema(
    repository.extend({
      number: z.number(),
      subscribed: z.boolean(),
      email: z.boolean().nullable().optional(),
      mute: z.enum(["mention", "close", "date"]).nullable().optional(),
      mutedUntil: z.string().optional(),
    }),
  )
  .action(async ({ parsedInput: { username, repo, number, ...body } }) => {
    await callApi((client) =>
      client.PUT(
        "/api/repositories/{username}/{repo}/issues/{number}/subscription",
        { params: { path: { username, repo, number } }, body },
      ),
    );

    revalidatePath(`/${username}/${repo}`, "layout");
  });

export const setRepositoryWatch = actionClient
  .inputSchema(
    repository.extend({
      level: z.enum(watchLevels),
      email: z.boolean().nullable().optional(),
      emailEvents: z.array(z.enum(emailEvents)).nullable().optional(),
      activities: z.array(z.enum(watchActivities)).optional(),
      labels: z.array(z.string()).optional(),
    }),
  )
  .action(async ({ parsedInput: { username, repo, ...body } }) => {
    await callApi((client) =>
      client.PUT("/api/repositories/{username}/{repo}/subscription", {
        params: { path: { username, repo } },
        body,
      }),
    );

    revalidatePath(`/${username}/${repo}`, "layout");
  });

const hour = z.number().int().min(0).max(23);

export const updateNotificationSettings = actionClient
  .inputSchema(
    z
      .object({
        emailReasons: z.array(z.enum(emailReasons)),
        emailEvents: z.array(z.enum(emailEvents)),
        digest: z.enum(["off", "hourly", "daily"]),
        digestHour: hour,
        quietStart: hour.nullable(),
        quietEnd: hour.nullable(),
        timeZone: z.string(),
        autoWatchCreated: z.boolean(),
        autoWatchJoined: z.boolean(),
      })
      .partial(),
  )
  .action(async ({ parsedInput: body }) => {
    await callApi((client) =>
      client.PATCH("/api/notifications/settings", { body }),
    );

    revalidatePath("/", "layout");
  });

export const setNotificationAddress = actionClient
  .inputSchema(
    z.object({ organization: z.string(), emailId: z.string().nullable() }),
  )
  .action(async ({ parsedInput: { organization, emailId } }) => {
    await callApi((client) =>
      client.PUT("/api/notifications/settings/addresses/{organization}", {
        params: { path: { organization } },
        body: { emailId },
      }),
    );

    revalidatePath("/settings/notifications");
  });
