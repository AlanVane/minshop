import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// Ordering matters: a paid Lightning invoice must settle before the generic
// reservation sweep frees the stock behind it.
const source = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');

describe('scheduled payment sweeps', () => {
  it('polls Lightning invoices before releasing reserved stock', () => {
    const lightning = source.indexOf('sweepExpiredLightningInvoices(db, origin)');
    const release = source.indexOf('releaseExpiredReservations(db, 50)');
    expect(lightning).toBeGreaterThan(-1);
    expect(release).toBeGreaterThan(-1);
    expect(lightning).toBeLessThan(release);
  });

  it('wires the Stripe sweep into the scheduled pass', () => {
    expect(source).toContain('sweepExpiredStripeSessions(db, origin)');
  });
});
