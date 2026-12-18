import type { Database } from '@ghost/db';

/** A database or a transaction: what a write that may run inside either one takes. */
export type Executor = Pick<
  Database,
  'select' | 'insert' | 'update' | 'delete' | 'execute'
>;

/** A transaction that can open a savepoint inside itself: what a write that must undo part of its own work takes. */
export type Transaction = Executor & Pick<Database, 'transaction'>;
