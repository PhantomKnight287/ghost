import type { ConfigService } from '@nestjs/config';

/** Read at boot: a typo must stop the API, not leave a setting of 0 or NaN. */
export function positiveInteger(
  config: ConfigService,
  name: string,
  fallback: number,
) {
  const value = config.get<string>(name);
  if (value === undefined || value === '') return fallback;
  if (!/^[1-9]\d*$/.test(String(value)))
    throw new Error(`${name} must be a positive whole number, not "${value}"`);
  return Number(value);
}
