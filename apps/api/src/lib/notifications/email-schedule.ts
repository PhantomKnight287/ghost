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
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  const localTime = (at: Date) => {
    const parts = clock.formatToParts(at);
    const read = (type: 'day' | 'hour' | 'minute') =>
      Number(parts.find((part) => part.type === type)?.value);
    return { day: read('day'), minutes: read('hour') * 60 + read('minute') };
  };
  const isQuiet = (at: Date) => {
    const { quietStart, quietEnd } = schedule;
    if (quietStart === null || quietEnd === null) return false;
    const hour = localTime(at).minutes / 60;
    return quietStart < quietEnd
      ? hour >= quietStart && hour < quietEnd
      : hour >= quietStart || hour < quietEnd;
  };

  let at = now;
  if (digested && schedule.digest === 'hourly') at = nextMultiple(now, HOUR_MS);
  if (digested && schedule.digest === 'daily') {
    const due = schedule.digestHour * 60;
    let before = localTime(at);
    let after = before;
    // Passing the hour counts as reaching it, since clocks going forward skip one. Coming to it again the same day does not, since clocks going back repeat one.
    do {
      before = after;
      at = nextMultiple(at, STEP_MS);
      after = localTime(at);
    } while (
      after.minutes < due ||
      (after.day === before.day && before.minutes >= due)
    );
  }
  while (isQuiet(at)) at = nextMultiple(at, STEP_MS);
  return at === now ? null : at;
}
