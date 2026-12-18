import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

import * as schema from "./schema/index.js";

export type Database = ReturnType<typeof createDatabase>["db"];

export function createPool(
  config: PoolConfig & { connectionString?: string } = {},
) {
  const connectionString = config.connectionString ?? process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }

  return new Pool({ ...config, connectionString });
}

export function createDatabase(
  config: PoolConfig & { connectionString?: string } = {},
) {
  const pool = createPool(config);
  const db = drizzle(pool, { schema, casing: "snake_case" });

  return { db, pool };
}

export type { Pool, PoolClient, PoolConfig } from "pg";
