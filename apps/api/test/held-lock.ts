import type { Database } from '@ghost/db';
import { sql } from 'drizzle-orm';
import { expect, vi } from 'vitest';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Runs `request` against rows another transaction holds: `hold` takes the locks, `request` starts and is seen waiting for one, then `finish` runs and the transaction commits. Resolves with what `request` answered. */
export async function whileHeld<T>(
  db: Database,
  {
    hold,
    request,
    finish,
  }: {
    hold: (tx: Tx) => Promise<unknown>;
    request: () => Promise<T>;
    finish?: (tx: Tx) => Promise<unknown>;
  },
) {
  let answer: Promise<T> | undefined;
  await db.transaction(async (tx) => {
    await hold(tx);
    const { rows } = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    );
    answer = request();
    // a rejection is the caller's to see, once the lock is gone
    answer.catch(() => {});
    await vi.waitFor(async () => {
      const blocked = await db.execute(
        sql`select 1 from pg_stat_activity where ${rows[0]!.pid} = any(pg_blocking_pids(pid))`,
      );
      expect(blocked.rows.length).toBeGreaterThan(0);
    }, 5_000);
    await finish?.(tx);
  });
  return answer!;
}
