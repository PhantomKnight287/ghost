import { heldUntil } from './email-schedule.js';

const schedule = {
  digest: 'off' as 'off' | 'hourly' | 'daily',
  digestHour: 8,
  quietStart: null as number | null,
  quietEnd: null as number | null,
  timeZone: 'UTC',
};
const held = (
  changes: Partial<typeof schedule>,
  now: string,
  digested = true,
) =>
  heldUntil(
    { ...schedule, ...changes },
    { digested, now: new Date(now) },
  )?.toISOString() ?? null;

describe('heldUntil', () => {
  it('sends at once without a digest or quiet hours', () => {
    expect(held({}, '2026-12-30T10:20:00Z')).toBeNull();
  });

  it('holds an hourly digest to the next hour, and only what is digested', () => {
    const hourly = { digest: 'hourly' as const };
    expect(held(hourly, '2026-12-30T10:20:00Z')).toBe(
      '2026-12-30T11:00:00.000Z',
    );
    expect(held(hourly, '2026-12-30T10:20:00Z', false)).toBeNull();
  });

  it.each([
    ['UTC', '2026-12-30T07:59:00Z', '2026-12-30T08:00:00.000Z'],
    ['UTC', '2026-12-30T08:00:00Z', '2026-12-31T08:00:00.000Z'],
    ['UTC', '2026-12-30T08:05:00Z', '2026-12-31T08:00:00.000Z'],
    ['UTC', '2026-12-30T23:50:00Z', '2026-12-31T08:00:00.000Z'],
    ['Asia/Kolkata', '2026-12-30T10:00:00Z', '2026-12-31T02:30:00.000Z'],
    // the night clocks go forward there
    ['America/New_York', '2026-03-08T04:00:00Z', '2026-03-08T12:00:00.000Z'],
  ])('holds a daily digest to 8:00 in %s from %s', (timeZone, now, at) => {
    expect(held({ digest: 'daily', timeZone }, now)).toBe(at);
  });

  it('sends a daily digest due at midnight, and one due in the hour clocks skip', () => {
    expect(
      held({ digest: 'daily', digestHour: 0 }, '2026-12-30T10:00:00Z'),
    ).toBe('2026-12-31T00:00:00.000Z');
    expect(
      held(
        { digest: 'daily', digestHour: 2, timeZone: 'America/New_York' },
        '2026-03-08T04:00:00Z',
      ),
    ).toBe('2026-03-08T07:00:00.000Z');
  });

  it('sends one daily digest on the night an hour repeats', () => {
    const repeated = {
      digest: 'daily' as const,
      digestHour: 1,
      timeZone: 'America/New_York',
    };
    expect(held(repeated, '2026-11-01T04:30:00Z')).toBe(
      '2026-11-01T05:00:00.000Z',
    );
    expect(held(repeated, '2026-11-01T05:10:00Z')).toBe(
      '2026-11-02T06:00:00.000Z',
    );
  });

  it.each([
    [22, 7, '2026-12-30T21:59:00Z', null],
    [22, 7, '2026-12-30T22:00:00Z', '2026-12-31T07:00:00.000Z'],
    [22, 7, '2026-12-31T03:10:00Z', '2026-12-31T07:00:00.000Z'],
    [22, 7, '2026-12-31T07:00:00Z', null],
    [12, 14, '2026-12-30T13:00:00Z', '2026-12-30T14:00:00.000Z'],
    [12, 14, '2026-12-30T11:00:00Z', null],
  ])('keeps quiet from %i to %i at %s', (quietStart, quietEnd, now, at) => {
    expect(held({ quietStart, quietEnd }, now, false)).toBe(at);
  });

  it('moves a digest due in quiet hours to their end', () => {
    expect(
      held(
        { digest: 'hourly', quietStart: 22, quietEnd: 7 },
        '2026-12-30T21:30:00Z',
      ),
    ).toBe('2026-12-31T07:00:00.000Z');
  });
});
