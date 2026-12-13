import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const route = readFileSync(
  new URL('../../src/pages/api/admin/payments/review.ts', import.meta.url),
  'utf8',
);
const page = readFileSync(
  new URL('../../src/pages/admin/orders/index.astro', import.meta.url),
  'utf8',
);

describe('underpaid review wiring', () => {
  it('lists review rows on the orders page', () => {
    expect(page).toContain('listReviewPendingPayments');
    expect(page).toContain('/api/admin/payments/review');
    expect(page).toContain('adminOrders.list.underpaidRelease');
  });

  it('routes both actions through the guarded handlers', () => {
    expect(route).toContain('releaseInventoryReservation');
    expect(route).toContain('markPendingReviewed');
    expect(route).toContain('recordPaidWebhookOrder');
    expect(route).toContain('row.status !== "review"');
  });
});
