import { Injectable, type PipeTransform } from '@nestjs/common';

import { GithubNotFoundError } from '../../lib/github/github.errors.js';

const INT4_MAX = 2_147_483_647;

/** Reads an id or number out of a GitHub-compatible path. One its column could not hold is not found, like an unknown id, where Postgres would fail on it, or rounding could land it on another row. */
@Injectable()
export class ParseIdPipe implements PipeTransform<string, number> {
  constructor(private readonly max: number) {}

  transform(value: string) {
    const id = Number(value);
    if (!/^\d+$/.test(value) || id > this.max) throw new GithubNotFoundError();
    return id;
  }
}

/** A `numeric_id`: a bigint column, read as a JavaScript number. */
export const NUMERIC_ID = new ParseIdPipe(Number.MAX_SAFE_INTEGER);

/** An issue, pull request or stack number: an integer column. */
export const NUMBER = new ParseIdPipe(INT4_MAX);
