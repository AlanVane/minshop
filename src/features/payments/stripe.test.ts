import { describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import type Stripe from 'stripe';
import {
  inspectStripeSession,
  recordStripePending,
  isStripeRefundStateEvent,
  stripeRefundIdempotencyKey,
  stripeRefundResult,
  stripeRefundSync,
  type StripeCheckoutClient,
} from './stripe';

/** Capture the values createPendingPayment binds, in column order. */
function captureDb() {
  const binds: unknown[][] = [];
  const db = {
    prepare(_sql: string) {
      return {
        bind(...args: unknown[]) {
          binds.push(args);
          return {
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, binds };
}

/** A client whose only live method is retrieve; no SDK or network involved. */
function fakeClient(session: Stripe.Checkout.Session) {
  const retrieve = vi.fn(async (_sessionId: string) => session);
  const client = {
    checkout: { sessions: { retrieve } },
    shippingRates: { retrieve: vi.fn() },
  } as unknown as StripeCheckoutClient;
  return { client, retrieve };
}

describe('recordStripePending', () => {
  it("writes a pending row keyed by the session id with backend 'stripe'", async () => {
    const { db, binds } = captureDb();
    const session = {
      id: 'cs_test_123',
      amount_total: 4321,
      currency: 'gbp',
      expires_at: 1_800_000_000,
    } as unknown as Stripe.Checkout.Session;

    await recordStripePending(db, session, {
      lineItems: [{ name: 'Thing', amountCents: 4321, currency: 'gbp', quantity: 1 }],
      successUrl: 'https://shop.test/order/ok',
      cancelUrl: 'https://shop.test/cart',
      orderItemsJson: '[{"id":"p1","q":1,"n":"Thing","p":4321}]',
      customerEmail: 'buyer@example.test',
      metadata: { public_id: 'ord_abc', reservation_id: 'res_1' },
    });

    expect(binds).toHaveLength(1);
    const row = binds[0];
    // createPendingPayment column order:
    // publicId, paymentHash, backend, bolt11, amountSat, amountTotalCents,
    // currency, email, items, shippingCents, ..., expiresAt, reservationId
    expect(row[0]).toBe('ord_abc');
    expect(row[1]).toBe('cs_test_123');
    expect(row[2]).toBe('stripe');
    expect(row[3]).toBeNull();
    expect(row[4]).toBeNull();
    expect(row[5]).toBe(4321);
    expect(row[6]).toBe('gbp');
    expect(row[7]).toBe('buyer@example.test');
    expect(row[8]).toBe('[{"id":"p1","q":1,"n":"Thing","p":4321}]');
    expect(row[9]).toBe(0);
    expect(row[14]).toBe(new Date((1_800_000_000 + 300) * 1000).toISOString());
    expect(row[15]).toBe('res_1');
  });
});

describe('inspectStripeSession', () => {
  const pending = { reservation_id: 'res_1', public_id: 'ord_1' };

  it('settles a paid session with the session id', async () => {
    const session = {
      id: 'cs_paid',
      payment_status: 'paid',
      status: 'complete',
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    const result = await inspectStripeSession(client, 'cs_paid', pending);

    expect(result?.order?.providerSessionId).toBe('cs_paid');
    expect(result?.settlePendingPaymentId).toBe('cs_paid');
    expect(retrieve).toHaveBeenCalledWith('cs_paid');
  });

  it('settles a no_payment_required session with the session id', async () => {
    const session = {
      id: 'cs_free',
      payment_status: 'no_payment_required',
      status: 'complete',
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    const result = await inspectStripeSession(client, 'cs_free', pending);

    expect(result?.order?.providerSessionId).toBe('cs_free');
    expect(result?.settlePendingPaymentId).toBe('cs_free');
    expect(retrieve).toHaveBeenCalledWith('cs_free');
  });

  it('releases an expired session reservation, falling back to the public id', async () => {
    const session = {
      id: 'cs_expired',
      payment_status: 'unpaid',
      status: 'expired',
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    expect(
      await inspectStripeSession(client, 'cs_expired', {
        reservation_id: 'res_1',
        public_id: 'ord_1',
      }),
    ).toEqual({ type: 'checkout.session.expired', releaseReservationId: 'res_1' });
    expect(
      await inspectStripeSession(client, 'cs_expired', {
        reservation_id: null,
        public_id: 'ord_1',
      }),
    ).toEqual({ type: 'checkout.session.expired', releaseReservationId: 'ord_1' });
    expect(retrieve).toHaveBeenCalledWith('cs_expired');
  });

  it('leaves an open, unpaid session pending', async () => {
    const session = {
      id: 'cs_open',
      payment_status: 'unpaid',
      status: 'open',
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    expect(await inspectStripeSession(client, 'cs_open', pending)).toBeNull();
    expect(retrieve).toHaveBeenCalledWith('cs_open');
  });

  it('releases a complete async session whose PaymentIntent failed', async () => {
    const session = {
      id: 'cs_async_failed',
      payment_status: 'unpaid',
      status: 'complete',
      amount_total: 1000,
      currency: 'usd',
      payment_intent: {
        id: 'pi_failed',
        status: 'requires_payment_method',
        amount: 1000,
        currency: 'usd',
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    expect(await inspectStripeSession(client, 'cs_async_failed', pending)).toEqual({
      type: 'checkout.session.async_payment_failed',
      releaseReservationId: 'res_1',
    });
  });

  it('settles a complete async session whose PaymentIntent succeeded', async () => {
    const session = {
      id: 'cs_async_paid',
      payment_status: 'unpaid',
      status: 'complete',
      amount_total: 1000,
      currency: 'usd',
      payment_intent: {
        id: 'pi_paid',
        status: 'succeeded',
        amount: 1000,
        currency: 'usd',
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    const result = await inspectStripeSession(client, 'cs_async_paid', pending);
    expect(result?.order?.providerSessionId).toBe('cs_async_paid');
    expect(result?.settlePendingPaymentId).toBe('cs_async_paid');
  });

  it('keeps a complete async session while the PaymentIntent is processing', async () => {
    const session = {
      id: 'cs_async_processing',
      payment_status: 'unpaid',
      status: 'complete',
      amount_total: 1000,
      currency: 'usd',
      payment_intent: {
        id: 'pi_processing',
        status: 'processing',
        amount: 1000,
        currency: 'usd',
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    expect(
      await inspectStripeSession(client, 'cs_async_processing', pending),
    ).toBeNull();
  });
});

describe('stripeRefundSync', () => {
  const paidCharge = {
    id: 'ch_paid',
    payment_intent: 'pi_paid',
    amount_refunded: 2000,
    currency: 'usd',
  } as unknown as Stripe.Charge;

  it('maps a paid charge to an absolute sync, monotonic by default', () => {
    const sync = stripeRefundSync('ev_paid', paidCharge, false);

    expect(sync).toEqual({
      eventId: 'ev_paid',
      providerPaymentId: 'pi_paid',
      providerChargeId: 'ch_paid',
      cumulativeRefundedCents: 2000,
      currency: 'usd',
    });
    // charge.refunded must never ask for a decrease.
    expect(sync && Object.hasOwn(sync, 'allowDecrease')).toBe(false);
  });

  it('carries allowDecrease only when the event is a refund-state change', () => {
    const sync = stripeRefundSync('ev_state', paidCharge, true);

    expect(sync?.allowDecrease).toBe(true);
    expect(sync?.cumulativeRefundedCents).toBe(2000);
  });

  it('resolves an expanded payment_intent', () => {
    const sync = stripeRefundSync(
      'ev_expanded',
      { ...paidCharge, payment_intent: { id: 'pi_expanded' } } as unknown as Stripe.Charge,
      true,
    );

    expect(sync?.providerPaymentId).toBe('pi_expanded');
  });

  it('returns null for a charge with no payment intent', () => {
    expect(
      stripeRefundSync(
        'ev_orphan',
        { ...paidCharge, payment_intent: null } as unknown as Stripe.Charge,
        true,
      ),
    ).toBeNull();
  });
});

describe('isStripeRefundStateEvent', () => {
  it('accepts every event that may lower the provider total', () => {
    expect(isStripeRefundStateEvent('charge.refund.updated')).toBe(true);
    expect(isStripeRefundStateEvent('refund.updated')).toBe(true);
    expect(isStripeRefundStateEvent('refund.failed')).toBe(true);
  });

  it('keeps creation events monotonic', () => {
    expect(isStripeRefundStateEvent('charge.refunded')).toBe(false);
    expect(isStripeRefundStateEvent('checkout.session.completed')).toBe(false);
  });
});

describe('stripeRefundIdempotencyKey', () => {
  it('scopes a refund to its checkout session', () => {
    expect(stripeRefundIdempotencyKey('cs_test_123')).toBe('refund-cs_test_123');
  });
});

describe('stripeRefundResult', () => {
  it('keeps a pending refund out of the succeeded path', () => {
    expect(stripeRefundResult({ id: 're_1', status: 'pending' })).toEqual({
      id: 're_1',
      status: 'pending',
      providerStatus: 'pending',
    });
    expect(
      stripeRefundResult({ id: 're_2', status: 'requires_action' }).status,
    ).toBe('pending');
  });

  it('treats failed and canceled as failures, succeeded as success', () => {
    expect(stripeRefundResult({ id: 're_3', status: 'failed' }).status).toBe(
      'failed',
    );
    expect(stripeRefundResult({ id: 're_4', status: 'canceled' }).status).toBe(
      'failed',
    );
    expect(
      stripeRefundResult({ id: 're_5', status: 'succeeded' }).status,
    ).toBe('succeeded');
  });
});
