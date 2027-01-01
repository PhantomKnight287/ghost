import { HttpStatus } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  is,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { type AnyPgColumn, PgColumn } from 'drizzle-orm/pg-core';

import { DomainError } from '../../domain/errors.js';

export class InvalidCursorError extends DomainError {
  status: number = HttpStatus.BAD_REQUEST;

  constructor() {
    super(`Invalid pagination cursor`);
  }
}

type KeyValue = Date | number | string;
/** A column, or a number worked out for each row. */
type Key = AnyPgColumn | SQL<number>;

const typeOf = (key: Key) => (is(key, PgColumn) ? key.dataType : 'number');

/** Keyset pagination over `keys`, compared left to right; each key is named for the row field its value is read from. The cursor is base64url so callers treat it as a token, not something to hand-build. */
export function keyset<Keys extends Record<string, Key>>({
  cursor,
  limit,
  keys,
  direction = 'desc',
  cursorDirection = direction,
}: {
  cursor: string | undefined;
  limit: number;
  keys: Keys;
  direction?: 'asc' | 'desc';
  /** The order `cursor` was handed out in, when this reads the other end of it: rows past the cursor in that order, fetched from the far end. */
  cursorDirection?: 'asc' | 'desc';
}) {
  const names = Object.keys(keys);
  // The comparisons take either kind; only their types want one at a time.
  const columns = Object.values(keys) as AnyPgColumn[];
  const order = direction === 'asc' ? asc : desc;
  const ascending = cursorDirection === 'asc';
  const values = cursor ? decode(cursor, columns) : undefined;
  // A cursor's timestamp keeps the milliseconds a Date holds, where the column keeps microseconds, so a timestamp key is compared by the millisecond it falls in: as ranges, which its index still serves.
  const past = (column: AnyPgColumn, value: KeyValue) => {
    if (!(value instanceof Date)) return (ascending ? gt : lt)(column, value);
    return ascending
      ? gte(column, new Date(value.getTime() + 1))
      : lt(column, value);
  };
  const same = (column: AnyPgColumn, value: KeyValue) =>
    value instanceof Date
      ? and(gte(column, value), lt(column, new Date(value.getTime() + 1)))
      : eq(column, value);

  return {
    where: values
      ? columns.reduceRight<SQL | undefined>(
          (tie, column, i) =>
            tie
              ? or(past(column, values[i]!), and(same(column, values[i]!), tie))
              : past(column, values[i]!),
          undefined,
        )
      : undefined,
    // Ordered by the same millisecond the cursor compares by, so rows sharing one follow their tie key both ways.
    orderBy: columns.map((column) =>
      order(
        typeOf(column) === 'date'
          ? sql`date_trunc('milliseconds', ${column})`
          : column,
      ),
    ),
    // One row past the page says whether another page follows.
    limit: limit + 1,
    page<Row extends Record<keyof Keys, unknown>>(rows: Row[]) {
      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      return {
        page,
        hasMore,
        nextCursor:
          hasMore && last ? encode(names.map((name) => last[name])) : null,
      };
    },
  };
}

/** The cursor `keyset` would hand out for a row with these key values, for a client that resumes after any row of a page, not only the last. */
export function keysetCursor(values: unknown[]) {
  return encode(values);
}

function encode(values: unknown[]) {
  return Buffer.from(
    values
      .map((value) =>
        value instanceof Date ? value.toISOString() : String(value),
      )
      .join('|'),
  ).toString('base64url');
}

function decode(cursor: string, columns: Key[]): KeyValue[] {
  const parts = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (parts.length !== columns.length) throw new InvalidCursorError();
  return parts.map((part, i) => {
    const type = typeOf(columns[i]!);
    const value =
      type === 'date'
        ? new Date(part)
        : type === 'number'
          ? Number(part)
          : part;
    if (!part || (typeof value !== 'string' && !Number.isFinite(+value)))
      throw new InvalidCursorError();
    return value;
  });
}
