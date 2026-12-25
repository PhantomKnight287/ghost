import { setTimeout as sleep } from 'node:timers/promises';

/** Each lost swap is another writer that got in between, so only a stream of them could outlast this. */
export const MAX_CAS_ATTEMPTS = 8;

const BASE_BACKOFF_MS = 50;
const MAX_BACKOFF_MS = 1000;

/** Waits before trying a lost swap of the index again, with jitter so that two losers do not meet twice. */
export async function casBackoff(attempt: number) {
  const ceiling = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
  await sleep(Math.round(ceiling * (0.5 + Math.random())));
}
