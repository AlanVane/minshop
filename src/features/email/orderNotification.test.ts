import { describe, expect, it, vi } from 'vitest';
import type { Order } from '../orders/db';
import { orderReference } from '../orders/number';
import { getConfig } from '../../config';
import { orderNotificationEmail } from './orderConfirmation';

// The builders default to the STORE's language (store.config.ts `locale`). Pin
// English so these assertions hold in a store configured for any locale.
vi.mock('../../i18n/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../i18n/index.ts')>();
  return { ...actual, storeI18n: () => actual.enI18n };
});

const order = (overrides: Partial<Order> = {}): Order =>
  ({
    id: 105,
    public_id: 'ord_zdpyy315je',
    provider_session_id: 'demo_session',
    email: 'buyer@example.com',
    amount_total_cents: 100,
    shipping_cents: 0,
    shipping_label: null,
    shipping_weight_grams: null,
    discount_cents: 0,
    tax_cents: 0,
    currency: 'usd',
    status: 'paid',
    payment_method: 'demo',
    provider_payment_id: null,
    provider_refunded_cents: 0,
    external_refunded_cents: 0,
    refund_review_reason: null,
    refund_reviewed_at: null,
    refund_reviewed_by: null,
    refunded_cents: 0,
    fulfillment_status: 'unfulfilled',
    tracking_carrier: null,
    tracking_number: null,
    fulfilled_at: null,
    label_url: null,
    click_drop_order_id: null,
    click_drop_pushed_at: null,
    click_drop_push_uncertain_at: null,
    click_drop_sync_dead_at: null,
    click_drop_synced_at: null,
    click_drop_sync_attempts: 0,
    click_drop_next_sync_at: null,
    delivery_method: null,
    ship_address: null,
    created_at: '2026-07-28 00:00:00',
    ...overrides,
  });

describe('orderNotificationEmail', () => {
  it('shows the sequential order number and public ID in the owner subject and message', () => {
    const message = orderNotificationEmail(
      order(),
      [],
      'owner@example.com',
      'https://demo.minshop.dev',
      'Minshop',
    );

    // ASCII hyphen: keeps the header out of RFC 2047 encoded-words in raw logs.
    // The heading carries the customer-facing reference, not the numeric row id.
    expect(message.subject).toBe('New Minshop order #zdpyy315je - ord_zdpyy315je');
    for (const body of [message.text, message.html]) {
      expect(body.toLowerCase()).toContain('order #zdpyy315je');
      expect(body).toContain('ord_zdpyy315je');
      expect(body).not.toContain('#105');
    }
    expect(message.html).toContain('/admin/orders/ord_zdpyy315je');
  });

  it('does not render null when a legacy order has no public ID', () => {
    const message = orderNotificationEmail(
      order({ public_id: null }),
      [],
      'owner@example.com',
      'https://demo.minshop.dev',
      'Minshop',
    );

    const reference = orderReference(null, 105, getConfig().orderNumber);
    expect(message.subject).toBe(`New Minshop order #${reference}`);
    expect(message.text).toContain('Public ID: —');
    expect(message.html).not.toContain('null');
    // A numeric /admin/orders/105 URL 404s, so the link is omitted entirely.
    expect(message.text).not.toContain('View in admin');
    expect(message.html).not.toContain('/admin/orders/');
  });
});
