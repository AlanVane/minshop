import type { D1Database } from '@cloudflare/workers-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertExpectedPayPalCapture,
  createPayPalProvider,
  paypalAmountValue,
  paypalOrderIdFromEvent,
  settlePayPalOrder,
} from './paypal';
import { methodBlockedByTax } from './index';
import type { StoreSettings } from '../settings/db';
import type { CreateCheckoutParams } from './provider';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('paypalAmountValue', () => {
  it('formats USD with two decimals', () => {
    expect(paypalAmountValue(1995, 'USD')).toBe('19.95');
    expect(paypalAmountValue(0, 'usd')).toBe('0.00');
  });

  it('uses the currency scale for zero-decimal currencies', () => {
    expect(paypalAmountValue(1500, 'JPY')).toBe('1500');
  });
});

describe('assertExpectedPayPalCapture', () => {
  it('accepts a matching completed capture', () => {
    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: 'USD' },
        {
          id: 'CAP-1',
          status: 'COMPLETED',
          amount: { value: '42.95', currency_code: 'USD' },
        },
      ),
    ).not.toThrow();
  });

  it('rejects amount, currency, or status mismatches', () => {
    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: 'USD' },
        {
          id: 'CAP-1',
          status: 'COMPLETED',
          amount: { value: '42.94', currency_code: 'USD' },
        },
      ),
    ).toThrow(/amount/);

    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: 'USD' },
        {
          id: 'CAP-1',
          status: 'COMPLETED',
          amount: { value: '42.95', currency_code: 'GBP' },
        },
      ),
    ).toThrow(/currency/);

    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: 'USD' },
        {
          id: 'CAP-1',
          status: 'PENDING',
          amount: { value: '42.95', currency_code: 'USD' },
        },
      ),
    ).toThrow(/PENDING/);
  });
});

describe('paypalOrderIdFromEvent', () => {
  it('reads the related order id from a capture event', () => {
    expect(
      paypalOrderIdFromEvent({
        event_type: 'PAYMENT.CAPTURE.DENIED',
        resource: {
          id: 'CAP-1',
          supplementary_data: { related_ids: { order_id: 'ORDER-1' } },
        },
      }),
    ).toBe('ORDER-1');
  });

  it('falls back to the resource id for order events', () => {
    expect(
      paypalOrderIdFromEvent({
        event_type: 'CHECKOUT.ORDER.VOIDED',
        resource: { id: 'ORDER-2' },
      }),
    ).toBe('ORDER-2');
  });
});

interface DbCall {
  sql: string;
  args: unknown[];
}

function fakeDb(firstRow: unknown = null) {
  const calls: DbCall[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          calls.push({ sql, args });
          return {
            async run() {
              return { meta: { changes: 1 } };
            },
            async first() {
              return firstRow;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, calls };
}

function checkoutParams(): CreateCheckoutParams {
  return {
    lineItems: [{ name: 'Tee', amountCents: 1995, currency: 'USD', quantity: 1 }],
    successUrl: 'https://shop.example/order/ord_x',
    cancelUrl: 'https://shop.example/cart',
    metadata: { public_id: 'ord_x', reservation_id: 'ord_x' },
    orderItemsJson: '[]',
    selectedShipping: {
      label: 'Tracked',
      amountCents: 500,
      weightGrams: 100,
      deliveryMethod: 'shipping',
      address: {
        name: 'Buyer',
        line1: '1 High St',
        line2: null,
        city: 'London',
        state: null,
        postal: 'SW1A 1AA',
        country: 'GB',
      },
      email: 'buyer@example.com',
    },
  };
}

describe('createPayPalProvider.createCheckout', () => {
  it('stores a pending row with a real expiry and the server-calculated total', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 300 }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'ORDER-1',
            links: [{ rel: 'payer-action', href: 'https://paypal.example/approve' }],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { db, calls } = fakeDb();
    const provider = createPayPalProvider(db, {
      clientId: 'test-client-create',
      clientSecret: 'secret',
      webhookId: 'webhook',
      apiBase: 'https://paypal.example',
    });

    const result = await provider.createCheckout(checkoutParams());
    expect(result.url).toBe('https://paypal.example/approve');

    const orderBody = String(fetchMock.mock.calls[1]?.[1]?.body ?? '');
    expect(orderBody).toContain('"value":"24.95"');
    expect(orderBody).toContain('"reference_id":"ord_x"');

    const pending = calls.find((call) => call.sql.includes('INSERT INTO pending_payments'));
    expect(pending).toBeTruthy();
    expect(pending!.args[2]).toBe('paypal');
    expect(pending!.args[6]).toBe('USD');
    const expiresAt = String(pending!.args[14] ?? '');
    expect(Number.isFinite(Date.parse(expiresAt))).toBe(true);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
  });
});

describe('createPayPalProvider.verifyWebhook', () => {
  it('returns the reservation release for an authoritative void event', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 300 }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ verification_status: 'SUCCESS' }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { db } = fakeDb({ public_id: 'pp_1', payment_hash: 'ORDER-1', status: 'pending' });
    const provider = createPayPalProvider(db, {
      clientId: 'test-client-webhook',
      clientSecret: 'secret',
      webhookId: 'webhook',
      apiBase: 'https://paypal.example',
    });

    const result = await provider.verifyWebhook(
      JSON.stringify({ event_type: 'CHECKOUT.ORDER.VOIDED', resource: { id: 'ORDER-1' } }),
      new Headers({
        'paypal-auth-algo': 'SHA256',
        'paypal-cert-url': 'https://paypal.example/cert',
        'paypal-transmission-id': 'transmission',
        'paypal-transmission-sig': 'sig',
        'paypal-transmission-time': 'time',
      }),
    );

    expect(result).toEqual({ type: 'CHECKOUT.ORDER.VOIDED', releaseReservationId: 'pp_1' });
  });
});

describe('methodBlockedByTax', () => {
  it('blocks PayPal only when automatic tax is on', () => {
    expect(methodBlockedByTax('paypal', { taxEnabled: true } as StoreSettings)).toBe(true);
    expect(methodBlockedByTax('paypal', { taxEnabled: false } as StoreSettings)).toBe(false);
  });
});

describe('settlePayPalOrder', () => {
  it('releases the reservation only from the provider VOIDED state', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 300 }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'ORDER-1', status: 'VOIDED' }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const { db } = fakeDb({ public_id: 'pp_1', payment_hash: 'ORDER-1', status: 'pending' });
    const result = await settlePayPalOrder(
      db,
      {
        clientId: 'test-client-sweep',
        clientSecret: 'secret',
        webhookId: 'webhook',
        apiBase: 'https://paypal.example',
      },
      'ORDER-1',
    );

    expect(result).toEqual({ type: 'paypal.voided', releaseReservationId: 'pp_1' });
  });
});
