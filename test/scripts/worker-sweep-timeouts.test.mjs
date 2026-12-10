import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// One provider that never answers must not hold the whole cron pass open and
// strand every later sweep, so each sweep is raced against a deadline. This
// guards the wiring: a newly added sweep cannot bypass the bound unnoticed.
const source = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');

const SWEEPS = [
  'sweepExpiredLightningInvoices',
  'releaseExpiredReservations',
  'sweepAbandonedGuestAccess',
  'sweepStaleNotifications',
  'sweepExpiredStripeSessions',
  'sweepExpiredOpenNodeCharges',
  'sweepExpiredSumUpCheckouts',
  'sweepExpiredPayPalOrders',
  'sweepExpiredChipPurchases',
  'sweepExpiredPaystackTransactions',
  'syncPendingClickDropOrders',
];

const pass = source.slice(
  source.indexOf('async function runScheduledSweeps'),
  source.indexOf('export default'),
);

const calls = [...pass.matchAll(/\b(sweep\w+|releaseExpiredReservations|syncPendingClickDropOrders)\s*\(/g)]
  .map((match) => ({ name: match[1], before: pass.slice(0, match.index) }));

describe('scheduled sweep deadlines', () => {
  it('schedules every known sweep exactly once', () => {
    expect(calls.map((call) => call.name).sort()).toEqual([...SWEEPS].sort());
  });

  it('wraps every sweep call in an awaited withTimeout', () => {
    for (const call of calls) {
      expect(call.before, `${call.name} must run inside withTimeout`).toMatch(
        /await\s+withTimeout\(\s*$/,
      );
    }
  });

  it('bounds every sweep with the same 15s deadline', () => {
    expect(pass.match(/\bwithTimeout\(/g) ?? []).toHaveLength(SWEEPS.length);
    expect(pass.match(/,\s*15_000,\s*'/g) ?? []).toHaveLength(SWEEPS.length);
  });
});
