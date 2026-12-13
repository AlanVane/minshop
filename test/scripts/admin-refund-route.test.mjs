import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The admin refund action must go through the shared provider boundary. The raw
// sync happily applies a total that, next to a hand-recorded refund, exceeds the
// order — and nothing later would open the review. A narrow source assertion
// stops a refactor from quietly reintroducing that invisible state.
const source = readFileSync(
  new URL('../../src/pages/api/admin/orders/[id].ts', import.meta.url),
  'utf8',
);
const start = source.indexOf('if (action === "refund")');
const end = source.indexOf('// Record money already returned');
const refundAction = source.slice(start, end);
const recordStart = source.indexOf('if (action === "record_refund")');
const recordEnd = source.indexOf('// Reconcile a refund');
const recordRefundAction = source.slice(recordStart, recordEnd);
const syncStart = source.indexOf('if (action === "sync_refund")');
const syncEnd = source.indexOf('// Correct a mistaken manual entry');
const syncRefundAction = source.slice(syncStart, syncEnd);
const fulfillStart = source.indexOf('if (action === "fulfill")');
const fulfillAction = source.slice(fulfillStart);
const panel = readFileSync(
  new URL('../../src/features/refunds/RefundPanel.astro', import.meta.url),
  'utf8',
);
const refundEvents = readFileSync(
  new URL('../../src/pages/api/admin/refunds.ts', import.meta.url),
  'utf8',
);

describe('admin order refund action', () => {
  it('is a distinct block in the route', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(recordStart).toBeGreaterThan(-1);
    expect(recordEnd).toBeGreaterThan(recordStart);
  });

  it('records the provider total through the review-syncing boundary', () => {
    expect(refundAction).toContain('syncProviderRefundWithReview(env.DB');
  });

  it('never calls the raw provider sync', () => {
    expect(refundAction).not.toMatch(/\bsyncProviderRefund\(/);
  });

  it('tags a merchant-initiated refund as provider_api', () => {
    expect(refundAction).toContain('kind: "provider_api"');
  });

  it('uses a retryable request key and the provider refund id for the ledger', () => {
    expect(refundAction).toContain('countProviderRefundCorrections');
    expect(refundAction).toContain('refund?.id ?? order.amount_total_cents');
  });

  it('does not mark a pending refund as completed', () => {
    expect(refundAction).toContain('refund?.status === "pending"');
    expect(refundAction).toContain('adminOrders.api.refundPending');
  });
});

describe('sync_refund action', () => {
  it('rejects a zero total instead of reading it as a no-op', () => {
    expect(syncStart).toBeGreaterThan(-1);
    expect(syncEnd).toBeGreaterThan(syncStart);
    expect(syncRefundAction).toMatch(/amount <= 0/);
  });

  it('keeps the reason and appends a per-render nonce to the key', () => {
    expect(syncRefundAction).toContain('`admin:sync:${id}:${amount}:${reason ?? ""}');
    // Without the nonce a re-sync of the same total after a correction collides
    // with the corrected row's key and is reported as a duplicate forever.
    expect(syncRefundAction).toContain('form.get("refund_nonce")');
    expect(syncRefundAction).toMatch(/\$\{\s*nonce \? `:\$\{nonce\}` : ""\s*\}/);
  });
});

describe('order action fallback', () => {
  it('has an explicit fulfill branch', () => {
    expect(fulfillStart).toBeGreaterThan(-1);
    expect(fulfillAction).toContain('fulfillOrder(env.DB');
  });

  it('refuses an unknown action instead of fulfilling', () => {
    expect(fulfillAction).toContain('adminOrders.api.unknownOrderAction');
    expect(fulfillAction).toMatch(/return fail\(t\("adminOrders\.api\.unknownOrderAction"\)\)/);
  });
});

describe('refund event retry', () => {
  it('preserves allowDecrease recorded with the event', () => {
    expect(refundEvents).toMatch(
      /stored\.allow_decrease === 1 && \{ allowDecrease: true \}/,
    );
  });
});

describe('manual refund idempotency nonce', () => {
  it('mints a fresh nonce per render and submits it with record_refund', () => {
    expect(panel).toMatch(/crypto\.randomUUID\(\)/);
    expect(panel).toContain('name="refund_nonce"');
    // The note stays: the nonce distinguishes renders, not the merchant's note.
    expect(panel).toContain('name="note"');
  });

  it('reads the nonce and appends it to the ledger key only when present', () => {
    expect(recordRefundAction).toContain('form.get("refund_nonce")');
    expect(recordRefundAction).toMatch(/\$\{\s*nonce \? `:\$\{nonce\}` : ""\s*\}/);
  });

  it('submits the same per-render nonce with sync_refund', () => {
    const from = panel.indexOf('value="sync_refund"');
    expect(from).toBeGreaterThan(-1);
    const syncForm = panel.slice(from, panel.indexOf('</form>', from));
    expect(syncForm).toContain('name="refund_nonce"');
  });
});
