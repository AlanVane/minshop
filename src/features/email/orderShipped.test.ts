import { describe, expect, it, vi } from 'vitest';
import type { Order } from '../orders/db';
import { orderShippedEmail } from './orderConfirmation';

// The builders default to the STORE's language (store.config.ts `locale`). Pin
// English so these assertions hold in a store configured for any locale.
vi.mock('../../i18n/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../i18n/index.ts')>();
  return { ...actual, storeI18n: () => actual.enI18n };
});

const order = (delivery_method: Order['delivery_method']): Order =>
  ({
    id: 105,
    public_id: 'ord_zdpyy315je',
    email: 'buyer@example.com',
    amount_total_cents: 100,
    currency: 'usd',
    status: 'paid',
    fulfillment_status: 'fulfilled',
    delivery_method,
    tracking_carrier: null,
    tracking_number: null,
  }) as Order;

describe('orderShippedEmail delivery-method copy', () => {
  it('tells a pickup customer the order is ready to collect', () => {
    const message = orderShippedEmail(order('pickup'), 'Minshop');

    expect(message.subject).toContain('ready to collect');
    expect(message.text).toContain('ready to collect');
    expect(message.html).toContain('ready to collect');
    expect(message.text).not.toContain('has shipped');
    expect(message.text).not.toContain('on its way');
  });

  it('keeps shipped wording for a shipping order', () => {
    const message = orderShippedEmail(order('shipping'), 'Minshop');

    expect(message.subject).toContain('has shipped');
    expect(message.text).toContain('has shipped');
    expect(message.html).toContain('on its way');
    expect(message.text).not.toContain('ready to collect');
  });

  it('tells a digital customer the order is ready to download', () => {
    const message = orderShippedEmail(order(null), 'Minshop');

    expect(message.subject).toContain('is ready');
    expect(message.text).toContain('ready to download');
    expect(message.html).toContain('Your order is ready');
    expect(message.text).not.toContain('has shipped');
    expect(message.text).not.toContain('ready to collect');
  });
});
