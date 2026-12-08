import { describe, expect, it } from 'vitest';
import { normalizeTimeZone, zonedWallTimeToUtc } from './timeZone';

describe('normalizeTimeZone', () => {
  it('accepts and canonicalizes supported time zones', () => {
    expect(normalizeTimeZone(' UTC ')).toBe('UTC');
    expect(normalizeTimeZone('America/New_York')).toBe('America/New_York');
  });

  it('rejects missing and unsupported time zones', () => {
    expect(normalizeTimeZone('')).toBeNull();
    expect(normalizeTimeZone('Not/A_Time_Zone')).toBeNull();
    expect(normalizeTimeZone(null)).toBeNull();
  });
});

describe('zonedWallTimeToUtc', () => {
  it('interprets the wall time in the given zone and returns canonical UTC', () => {
    expect(zonedWallTimeToUtc('2026-12-31T18:00', 'UTC')).toBe('2026-12-31 18:00:00');
    expect(zonedWallTimeToUtc('2026-01-15T18:00', 'America/New_York')).toBe('2026-01-15 23:00:00');
    expect(zonedWallTimeToUtc('2026-07-15T18:00', 'America/New_York')).toBe('2026-07-15 22:00:00');
    expect(zonedWallTimeToUtc('2026-06-01T00:00', 'Asia/Tokyo')).toBe('2026-05-31 15:00:00');
  });

  it('keeps seconds when the input includes them', () => {
    expect(zonedWallTimeToUtc('2026-12-31T18:00:30', 'Europe/London')).toBe('2026-12-31 18:00:30');
  });

  it('rejects malformed values, impossible dates, and invalid zones', () => {
    expect(zonedWallTimeToUtc('2026-12-31', 'UTC')).toBeNull();
    expect(zonedWallTimeToUtc('2026-02-30T10:00', 'UTC')).toBeNull();
    expect(zonedWallTimeToUtc('2026-12-31T18:00', 'Not/A_Time_Zone')).toBeNull();
  });

  it('rejects skipped wall times and resolves ambiguous ones deterministically', () => {
    // 02:30 does not exist on the US spring-forward day.
    expect(zonedWallTimeToUtc('2026-03-08T02:30', 'America/New_York')).toBeNull();
    // 01:30 occurs twice on the fall-back day; the first (EDT) is chosen.
    expect(zonedWallTimeToUtc('2026-11-01T01:30', 'America/New_York')).toBe('2026-11-01 05:30:00');
  });
});
