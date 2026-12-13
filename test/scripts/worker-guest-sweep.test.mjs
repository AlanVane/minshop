import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/worker.ts', import.meta.url), 'utf8');
const outboxSource = readFileSync(
  new URL('../../src/features/email/outbox.ts', import.meta.url),
  'utf8',
);

// The guest-access sweep has deadlines of its own — no provider callback and no
// store URL — so it must not sit behind the `if (origin)` gate that protects the
// notification retry.
describe('scheduled guest-access sweep', () => {
  it('runs unconditionally, before the origin-gated notification sweep', () => {
    const guest = source.indexOf('sweepAbandonedGuestAccess(db)');
    const gate = source.indexOf('if (origin) {');
    expect(guest).toBeGreaterThan(-1);
    expect(gate).toBeGreaterThan(-1);
    expect(guest).toBeLessThan(gate);
  });

  // R-D5: the scheduled pass is the only driver. Nesting it in the notification
  // sweep ran the same bounded work twice per cron tick (and again per sale).
  it('is not also nested inside the notification sweep', () => {
    expect(outboxSource).not.toContain('sweepAbandonedGuestAccess');
  });
});
