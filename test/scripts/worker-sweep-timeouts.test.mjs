import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// One provider that never answers must not hold the whole cron pass open and
// strand every later sweep, so every step is raced against a deadline. This
// guards the wiring: a newly added sweep cannot bypass the bounded pass.
const source = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');
const runner = readFileSync(
  new URL('../../src/features/ops/scheduledPass.ts', import.meta.url),
  'utf8',
);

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
  .map((match) => match[1]);

describe('scheduled sweep deadlines', () => {
  it('schedules every known sweep exactly once', () => {
    expect(calls.sort()).toEqual([...SWEEPS].sort());
  });

  it('runs the whole list through the shared bounded pass', () => {
    expect(pass).toContain('await runScheduledPass(steps, { timeoutMs: 15_000 });');
    expect(pass).not.toContain('withTimeout(');
  });

  it('wraps each step in the runner with the deadline', () => {
    expect(runner).toContain('await withTimeout(');
    expect(runner).toContain('timeoutMs = 15_000');
    expect(runner).toContain('catch (error)');
    expect(runner).toContain('log(step.label, error)');
  });
});
