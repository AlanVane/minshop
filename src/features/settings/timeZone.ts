// A small always-available fallback if the runtime lacks Intl.supportedValuesOf.
const COMMON_ZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/** Every IANA time zone the runtime knows (~400+), for the store time-zone picker. */
export function allTimeZones(): string[] {
  try {
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    return intl.supportedValuesOf?.('timeZone') ?? COMMON_ZONES;
  } catch {
    return COMMON_ZONES;
  }
}

/** Return a canonical supported IANA time zone, or null for invalid input. */
export function normalizeTimeZone(value: string | null | undefined): string | null {
  const zone = value?.trim();
  if (!zone) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * Interpret a `datetime-local` wall-clock value ("YYYY-MM-DDTHH:MM[:SS]") in an
 * IANA time zone and return the canonical UTC timestamp SQLite's
 * `datetime('now')` writes ("YYYY-MM-DD HH:MM:SS"). Null for malformed input,
 * an invalid zone, or a wall time the zone skips at a DST jump.
 *
 * The offset is resolved from the zone itself (not the server's local zone) and
 * iterated twice, so times either side of a DST boundary convert correctly.
 */
export function zonedWallTimeToUtc(value: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0'] = match;
  const guess = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
  // Date.UTC silently normalizes 2026-02-30 to March; reject anything that moved.
  const check = new Date(guess);
  if (
    check.getUTCFullYear() !== +year ||
    check.getUTCMonth() !== +month - 1 ||
    check.getUTCDate() !== +day ||
    check.getUTCHours() !== +hour ||
    check.getUTCMinutes() !== +minute ||
    check.getUTCSeconds() !== +second
  ) {
    return null;
  }
  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const wallAt = (epoch: number): number => {
      const parts: Record<string, string> = {};
      for (const part of formatter.formatToParts(new Date(epoch))) parts[part.type] = part.value;
      return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    };
    const first = guess - (wallAt(guess) - guess);
    const utc = guess - (wallAt(first) - first);
    // A skipped wall time (spring forward) has no matching instant.
    if (wallAt(utc) !== guess) return null;
    return new Date(utc).toISOString().slice(0, 19).replace('T', ' ');
  } catch {
    return null;
  }
}
