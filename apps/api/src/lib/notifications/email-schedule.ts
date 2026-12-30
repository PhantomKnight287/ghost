import type { schema } from '@ghost/db';

type Schedule = Pick<
  typeof schema.notificationSettings.$inferSelect,
  'digest' | 'digestHour' | 'quietStart' | 'quietEnd' | 'timeZone'
>;

// Every time zone's offset is a multiple of it, so each local hour starts on a step.
const STEP_MS = 15 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const nextMultiple = (at: Date, ms: number) =>
  new Date((Math.floor(at.getTime() / ms) + 1) * ms);

/** When an email wanted at `now` goes out: null for at once, or the end of the digest period or quiet hours holding it. */
export function heldUntil(
  schedule: Schedule,
  { digested, now }: { digested: boolean; now: Date },
): Date | null {
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: schedule.timeZone,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  const minutesAt = (at: Date) => {
    const parts = clock.formatToParts(at);
    const read = (type: 'hour' | 'minute') =>
      Number(parts.find((part) => part.type === type)?.value);
    return read('hour') * 60 + read('minute');
  };
  const isQuiet = (at: Date) => {
    const { quietStart, quietEnd } = schedule;
    if (quietStart === null || quietEnd === null) return false;
    const hour = minutesAt(at) / 60;
    return quietStart < quietEnd
      ? hour >= quietStart && hour < quietEnd
      : hour >= quietStart || hour < quietEnd;
  };

  let at = now;
  if (digested && schedule.digest === 'hourly') at = nextMultiple(now, HOUR_MS);
  if (digested && schedule.digest === 'daily') {
    const due = schedule.digestHour * 60;
    let before: number;
    // Passing the hour counts as reaching it: clocks going forward skip one.
    do {
      before = minutesAt(at);
      at = nextMultiple(at, STEP_MS);
    } while (minutesAt(at) < due || (before >= due && before <= minutesAt(at)));
  }
  while (isQuiet(at)) at = nextMultiple(at, STEP_MS);
  return at === now ? null : at;
}
