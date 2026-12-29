import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { type RouteDeps, type RouteEnv, signedIn } from "./setup.ts";

const ACTIVITY_PAGE = 50;
const activityQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  direction: z.enum(["ghost", "github"]).optional(),
  problems: z.literal("true").optional(),
  /** Comma-separated. */
  kinds: z
    .string()
    .max(200)
    .regex(/^[a-z_,]+$/)
    .optional(),
  search: z
    .string()
    .trim()
    .max(200)
    // Postgres text cannot hold one, so it would refuse the query.
    .refine((text) => !text.includes("\0"))
    .optional(),
});

/** The dashboard and a sync's page: list, read, its log, pause, resume, resync, clean up, delete. Another user's sync answers 404, as if it did not exist. */
export function syncRoutes(deps: RouteDeps) {
  const app = new Hono<RouteEnv>();
  const owned: MiddlewareHandler<RouteEnv> = async (c, next) => {
    const sync = await deps.store.getSync(c.req.param("id") ?? "");
    if (!sync || sync.ownerId !== c.get("userId"))
      return c.json({ error: "No such sync." }, 404);
    await next();
  };

  app.use("/api/*", signedIn(deps));
  app.use("/api/syncs/:id", owned);
  app.use("/api/syncs/:id/*", owned);

  app.get("/api/syncs", async (c) =>
    c.json({ syncs: await deps.store.listSyncs({ ownerId: c.get("userId") }) }),
  );

  app.get("/api/syncs/:id", async (c) => {
    const id = c.req.param("id");
    const refs = await deps.store.listRefs(id);
    const flagged = refs.flatMap((ref) =>
      ref.diverged
        ? [
            {
              name: ref.name,
              ghost: ref.diverged.ghost,
              github: ref.diverged.github,
              reason: ref.diverged.reason,
            },
          ]
        : [],
    );
    const counts = {
      refs: refs.filter((ref) => ref.baseSha && !ref.diverged).length,
      ...(await deps.store.countLinks(id)),
    };
    // The install links let the page offer a fix when an app no longer covers a repository.
    return c.json({
      sync: await deps.store.getSync(id),
      flagged,
      counts,
      installUrl: deps.installUrl,
      webUrl: deps.webUrl,
    });
  });

  /** A page of the log, newest first; `next` is the `before` of the page after it, or null at the end. */
  app.get("/api/syncs/:id/activity", async (c) => {
    const query = activityQuery.safeParse(c.req.query());
    if (!query.success)
      return c.json({ error: "That log filter is not valid." }, 400);
    const { problems, kinds, ...filter } = query.data;
    const rows = await deps.store.listActivity(
      c.req.param("id"),
      ACTIVITY_PAGE + 1,
      { ...filter, problems: Boolean(problems), kinds: kinds?.split(",") },
    );
    const entries = rows.slice(0, ACTIVITY_PAGE);
    return c.json({
      entries,
      next: rows.length > ACTIVITY_PAGE ? (entries.at(-1)?.id ?? null) : null,
    });
  });

  const log = (syncId: string, summary: string) =>
    deps.store.addActivity({
      syncId,
      direction: null,
      kind: "sync",
      summary,
      error: null,
    });

  app.post("/api/syncs/:id/pause", async (c) => {
    await deps.store.updateSync(c.req.param("id"), { status: "paused" });
    await log(c.req.param("id"), "Paused");
    return c.json({ ok: true });
  });

  // Resuming also clears a disconnect; the reconcile it starts checks the owner and installations again and disconnects anew if they are still missing.
  app.post("/api/syncs/:id/resume", async (c) => {
    const id = c.req.param("id");
    await deps.store.updateSync(id, {
      status: "active",
      disconnectReason: null,
      lastError: null,
    });
    await log(id, "Resumed; catching up with both sides");
    await deps.reconcileNow(id);
    return c.json({ ok: true });
  });

  app.post("/api/syncs/:id/resync", async (c) => {
    await log(c.req.param("id"), "Resync requested");
    await deps.reconcileNow(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/syncs/:id/cleanup", async (c) => {
    await log(c.req.param("id"), "Fork branch cleanup requested");
    await deps.cleanUpNow(c.req.param("id"));
    return c.json({ ok: true });
  });

  // Deleting a sync stops it and forgets it; neither repository is touched.
  app.delete("/api/syncs/:id", async (c) => {
    const id = c.req.param("id");
    await deps.store.deleteSync(id);
    await deps.removeMirror(id);
    return c.json({ ok: true });
  });

  return app;
}
