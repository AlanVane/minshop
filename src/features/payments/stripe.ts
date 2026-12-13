import Stripe from 'stripe';
import type { D1Database } from '@cloudflare/workers-types';
import type {
  PaymentProvider,
  CreateCheckoutParams,
  CheckoutResult,
  WebhookResult,
  RefundSyncInput,
} from './provider';
import { STRIPE_CHECKOUT_TTL_SECONDS, RESERVATION_EXPIRY_GRACE_SECONDS } from './provider';
import { createPendingPayment } from './lightning/pending';
import { stripeAllowedCountries } from './stripeCountries.ts';
import { parseCheckoutSnapshot, SNAPSHOT_ISSUE_RAW_MAX, type CheckoutSnapshotItem } from '../orders/checkoutSnapshot.ts';
import type { SnapshotIssue } from '../orders/db.ts';

/**
 * The delivery mode a chosen Stripe rate encodes. Session creation stamps every
 * rate's metadata with delivery: pickup|shipping; anything else (older sessions
 * created before that stamping, hand-made rates) is 'unknown' — which blocks
 * label purchase rather than being coalesced into a delivery order, because the
 * customer may have chosen pickup.
 */
export function classifyRateDelivery(
  metadata: Record<string, string> | null | undefined,
): 'pickup' | 'shipping' | 'unknown' {
  const d = metadata?.delivery;
  return d === 'pickup' ? 'pickup' : d === 'shipping' ? 'shipping' : 'unknown';
}

// Shipping details have moved across Stripe API versions (session.shipping_details
// → session.collected_information.shipping_details); this is the shape we read.
type ShippingDetails = {
  name?: string | null;
  address?: {
    line1?: string | null;
    line2?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
    country?: string | null;
  } | null;
} | null;

/**
 * Persist the marker the sweep needs to recover a lost Stripe callback.
 *
 * Stripe is the only hosted rail whose expiry/failure arrives solely by webhook;
 * without a pending row an abandoned checkout's inventory hold is invisible to
 * every cron and stays active forever. `expires_at` adds the same grace the
 * reservation uses, so the sweep only tries a session once it is due back.
 */
export async function recordStripePending(
  db: D1Database,
  session: Stripe.Checkout.Session,
  params: CreateCheckoutParams,
): Promise<void> {
  const publicId = params.metadata?.public_id ?? crypto.randomUUID();
  const amountTotalCents =
    session.amount_total ??
    params.lineItems.reduce((sum, line) => sum + line.amountCents * line.quantity, 0) +
      (params.selectedShipping?.amountCents ?? 0);
  const currency = session.currency ?? params.lineItems[0]?.currency ?? 'usd';
  const expiresAt = new Date(
    (session.expires_at + RESERVATION_EXPIRY_GRACE_SECONDS) * 1000,
  ).toISOString();

  await createPendingPayment(db, {
    publicId,
    paymentHash: session.id,
    backend: 'stripe',
    bolt11: null,
    amountSat: null,
    amountTotalCents,
    currency,
    email: params.customerEmail ?? null,
    itemsJson: params.orderItemsJson ?? null,
    shippingCents: 0,
    reservationId: params.metadata?.reservation_id ?? null,
    expiresAt,
  });
}

/**
 * The slice of the Stripe SDK the settlement helpers touch. Narrowing it to the
 * client they use lets the paid/expired/open decision be unit-tested without the
 * SDK or network.
 */
export type StripeCheckoutClient = Pick<Stripe, 'checkout' | 'shippingRates'>;

/**
 * Build the settled-order result from a paid Stripe Checkout session. Used by
 * both the webhook path and the lost-callback sweep, so the order shape (line
 * snapshot, shipping label/mode, tax, discount, address) cannot drift between
 * them.
 */
export async function buildStripePaidResult(
  stripe: StripeCheckoutClient,
  session: Stripe.Checkout.Session,
  type: string,
): Promise<WebhookResult> {
  // Recover the line snapshot we stashed at checkout, if present.
  let items: CheckoutSnapshotItem[] | undefined;
  let snapshotIssue: SnapshotIssue | null = null;
  const raw = session.metadata?.items;
  if (raw) {
    const parsed = parseCheckoutSnapshot(raw);
    if (parsed) {
      items = parsed;
    } else {
      snapshotIssue = {
        source: 'stripe',
        reference: session.id,
        raw: raw.slice(0, SNAPSHOT_ISSUE_RAW_MAX),
      };
      // Record the order header without line items, but leave a trace so
      // the missing lines are diagnosable instead of silently vanishing.
      console.error(
        JSON.stringify({
          event: 'checkout_snapshot_parse_failed',
          source: 'stripe',
          session: session.id,
          publicId: session.metadata?.public_id ?? null,
        }),
      );
    }
  }

  // Shipping: amount charged + collected address (location varies by API
  // version — try the newer `collected_information` first).
  // `total_details.amount_shipping` is the reliable field on completed
  // sessions; `shipping_cost` is often undefined unless expanded.
  const shippingCents =
    session.total_details?.amount_shipping ?? session.shipping_cost?.amount_total ?? 0;
  // WHICH service the customer picked is only knowable after the fact: the
  // rate is chosen on Stripe's page. `display_name` is the label we sent as
  // `shipping_rate_data.display_name`, so no duplicate metadata is needed.
  let shippingLabel: string | null = null;
  let deliveryMethod: 'pickup' | 'shipping' | 'unknown' | null = null;
  const rateRef = session.shipping_cost?.shipping_rate;
  if (typeof rateRef === 'string') {
    try {
      const rate = await stripe.shippingRates.retrieve(rateRef);
      shippingLabel = rate.display_name ?? null;
      deliveryMethod = classifyRateDelivery(rate.metadata);
    } catch {
      // A missing rate must not fail an otherwise valid paid order — but
      // the MODE cannot be guessed either: the customer may have chosen
      // pickup. 'unknown' blocks label purchase until reconciled, where
      // a null would have been coalesced into a delivery order.
      deliveryMethod = 'unknown';
    }
  } else if (rateRef && typeof rateRef === 'object') {
    shippingLabel = rateRef.display_name ?? null;
    deliveryMethod = classifyRateDelivery(rateRef.metadata);
  }
  const weightRaw = session.metadata?.shipping_weight_grams;
  const shippingWeightGrams =
    weightRaw != null && weightRaw !== '' && Number.isSafeInteger(Number(weightRaw))
      ? Number(weightRaw)
      : null;
  // Discount applied via a promotion code (0 when none).
  const discountCents = session.total_details?.amount_discount ?? 0;
  // Sales tax / VAT computed by Stripe Tax (0 when off/none).
  const taxCents = session.total_details?.amount_tax ?? 0;
  const sd: ShippingDetails =
    (
      session as unknown as {
        collected_information?: { shipping_details?: ShippingDetails };
      }
    ).collected_information?.shipping_details ??
    (session as unknown as { shipping_details?: ShippingDetails }).shipping_details ??
    null;
  const a = sd?.address;
  const shippingAddress = a
    ? {
        name: sd?.name ?? null,
        line1: a.line1 ?? null,
        line2: a.line2 ?? null,
        city: a.city ?? null,
        state: a.state ?? null,
        postal: a.postal_code ?? null,
        country: a.country ?? null,
      }
    : null;

  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : (session.payment_intent?.id ?? null);

  return {
    type,
    settlePendingPaymentId: session.id,
    order: {
      providerSessionId: session.id,
      providerPaymentId: paymentIntentId,
      publicId: session.metadata?.public_id ?? undefined,
      reservationId: session.metadata?.reservation_id ?? undefined,
      email: session.customer_details?.email ?? null,
      amountTotalCents: session.amount_total ?? 0,
      shippingCents,
      shippingLabel,
      shippingWeightGrams,
      deliveryMethod,
      discountCents,
      taxCents,
      shippingAddress,
      currency: session.currency ?? 'usd',
      items,
      snapshotIssue,
    },
  };
}

/**
 * Apply the settlement decision to a Stripe Checkout session. The API is
 * authority: a paid session is only settled from Stripe's own answer, and an
 * expired one releases. Anything still open returns null so the row waits.
 */
export async function inspectStripeSession(
  client: StripeCheckoutClient,
  sessionId: string,
  pending: { reservation_id: string | null; public_id: string },
): Promise<WebhookResult | null> {
  const session = await client.checkout.sessions.retrieve(sessionId);
  if (
    session.payment_status === 'paid' ||
    session.payment_status === 'no_payment_required'
  ) {
    return buildStripePaidResult(client, session, 'stripe.paid');
  }
  if (session.status === 'expired') {
    return {
      type: 'checkout.session.expired',
      releaseReservationId: pending.reservation_id ?? pending.public_id,
    };
  }
  // Delayed payment methods can leave a COMPLETE session permanently `unpaid`:
  // the session no longer expires, so waiting for `status === 'expired'` holds
  // stock forever. The PaymentIntent is the authority for what happened next.
  // A lost async success settles; a failed/canceled intent releases; anything
  // still processing keeps the hold for the next pass.
  if (session.status === 'complete' && session.payment_status === 'unpaid') {
    const expanded = await client.checkout.sessions.retrieve(sessionId, {
      expand: ['payment_intent'],
    });
    const intent =
      typeof expanded.payment_intent === 'object' &&
      expanded.payment_intent !== null
        ? expanded.payment_intent
        : null;
    if (
      intent?.status === 'succeeded' &&
      intent.amount === expanded.amount_total &&
      intent.currency === expanded.currency
    ) {
      return buildStripePaidResult(client, expanded, 'stripe.paid');
    }
    if (
      intent?.status === 'canceled' ||
      intent?.status === 'requires_payment_method'
    ) {
      return {
        type: 'checkout.session.async_payment_failed',
        releaseReservationId: pending.reservation_id ?? pending.public_id,
      };
    }
  }
  return null;
}

/** Fetch the session through the real SDK and delegate to inspectStripeSession. */
export async function settleStripeSession(
  secretKey: string,
  sessionId: string,
  pending: { reservation_id: string | null; public_id: string },
): Promise<WebhookResult | null> {
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 10_000,
  });
  return inspectStripeSession(stripe, sessionId, pending);
}

/**
 * Map a Charge's own refund state onto the port's sync payload.
 *
 * Pure and exported so the mapping is unit-testable without the SDK or network.
 * `allowDecrease` is carried only for refund-STATE events: `charge.refunded`
 * fires when a refund is created and its total never goes down legitimately,
 * while `charge.refund.updated` / `refund.failed` report a refund that failed
 * or was cancelled — the one case where the provider's cumulative total DOES
 * decrease and must be followed.
 *
 * Returns null when the charge names no PaymentIntent: there is then no order
 * to correlate, so the caller answers the event without a sync.
 */
export function stripeRefundSync(
  eventId: string,
  charge: Stripe.Charge,
  allowDecrease: boolean,
): RefundSyncInput | null {
  const pi =
    typeof charge.payment_intent === 'string'
      ? charge.payment_intent
      : (charge.payment_intent?.id ?? null);
  if (!pi) return null;
  return {
    eventId,
    providerPaymentId: pi,
    providerChargeId: charge.id,
    cumulativeRefundedCents: charge.amount_refunded ?? 0,
    currency: charge.currency ?? null,
    ...(allowDecrease && { allowDecrease: true }),
  };
}

/**
 * Idempotency key for a refund. Stripe rejects a replay with the same key
 * instead of refunding twice, so a retried request after a timeout returns the
 * refund that already exists rather than taking the money again.
 */
export function stripeRefundIdempotencyKey(sessionId: string): string {
  return `refund-${sessionId}`;
}

/**
 * Events that may carry a refund-STATE change, including a decrease when a
 * refund fails or is cancelled. `charge.refund.updated` is deprecated but still
 * sent for refunds with a charge; `refund.updated` covers the rest.
 */
export function isStripeRefundStateEvent(type: string): boolean {
  return (
    type === 'charge.refund.updated' ||
    type === 'refund.failed' ||
    type === 'refund.updated'
  );
}

/**
 * Normalize Stripe's refund status for the admin route. `pending` and
 * `requires_action` are real refunds that have not completed; treating them as
 * success would mark the order fully refunded and mail the customer before any
 * money moved. `canceled` is terminal, like `failed`.
 */
export function stripeRefundResult(refund: {
  id: string;
  status?: string | null;
}): { id: string; status: 'succeeded' | 'pending' | 'failed'; providerStatus?: string } {
  return {
    id: refund.id,
    status:
      refund.status === 'succeeded'
        ? 'succeeded'
        : refund.status === 'failed' || refund.status === 'canceled'
          ? 'failed'
          : 'pending',
    providerStatus: refund.status ?? undefined,
  };
}

/**
 * Stripe adapter for the PaymentProvider port. createFetchHttpClient() is
 * required on Workers (no Node HTTP), and webhook verification must use the
 * async (WebCrypto) path.
 */
export function createStripeProvider(
  db: D1Database,
  secretKey: string,
  webhookSecret: string,
): PaymentProvider {
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 10_000,
  });

  return {
    async createCheckout(params: CreateCheckoutParams): Promise<CheckoutResult> {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        // Keep the hosted session within the inventory reservation window.
        expires_at: Math.floor(Date.now() / 1000) + STRIPE_CHECKOUT_TTL_SECONDS,
        line_items: params.lineItems.map((li) => ({
          price_data: {
            currency: li.currency,
            unit_amount: li.amountCents,
            // Stripe Tax requires a tax_behavior on inline prices; 'exclusive' =
            // tax added on top of the listed price (typical for US).
            ...(params.automaticTax && { tax_behavior: 'exclusive' as const }),
            product_data: {
              name: li.name,
              ...(li.imageUrl && { images: [li.imageUrl] }),
            },
          },
          quantity: li.quantity,
        })),
        success_url: params.successUrl,
        cancel_url: params.cancelUrl,
        ...((params.metadata || params.shipping?.shipmentWeightGrams != null) && {
          metadata: {
            ...(params.metadata ?? {}),
            // Stripe picks the rate AFTER the session exists, so the weight it was
            // priced at has to travel with the session to reach the order.
            ...(params.shipping?.shipmentWeightGrams != null && {
              shipping_weight_grams: String(params.shipping.shipmentWeightGrams),
            }),
          },
        }),
        ...(params.allowPromotionCodes && { allow_promotion_codes: true }),
        ...(params.automaticTax && { automatic_tax: { enabled: true } }),
        ...(params.shipping && {
          shipping_address_collection: {
            allowed_countries: stripeAllowedCountries(
              params.shipping.addressCountries,
              params.shipping.hasCatchAll === true,
            ) as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[],
          },
          shipping_options: params.shipping.options.map((o) => ({
            shipping_rate_data: {
              type: 'fixed_amount' as const,
              display_name: o.label,
              fixed_amount: {
                amount: o.amountCents,
                currency: params.lineItems[0]?.currency ?? 'usd',
              },
              // The mode travels as rate metadata because the label is merchant
              // prose: settlement reads this back to record delivery_method
              // without parsing "Local pickup" out of display text.
              metadata: { delivery: o.pickup ? 'pickup' : 'shipping' },
              ...(params.automaticTax && { tax_behavior: 'exclusive' as const }),
            },
          })),
        }),
      });
      if (!session.url) {
        throw new Error('Stripe did not return a checkout URL');
      }
      // Marker for the sweep: a lost expiry/failure webhook must not strand the
      // reservation. A failed write throws out of createCheckout, whose caller
      // releases the hold.
      await recordStripePending(db, session, params);
      return { url: session.url };
    },

    async verifyWebhook(payload: string, headers: Headers): Promise<WebhookResult> {
      const signature = headers.get('stripe-signature');
      if (!signature) {
        throw new Error('Missing stripe-signature header');
      }
      const event = await stripe.webhooks.constructEventAsync(
        payload,
        signature,
        webhookSecret,
      );

      if (
        event.type === 'checkout.session.expired' ||
        event.type === 'checkout.session.async_payment_failed'
      ) {
        return {
          type: event.type,
          releaseReservationId: event.data.object.metadata?.reservation_id ?? undefined,
        };
      }

      // Fulfil on a completed session OR a later async success (delayed methods —
      // bank debits, etc. — fire `completed` while still unpaid, then this event
      // once funds clear). Never treat an `unpaid` session as paid.
      // https://docs.stripe.com/checkout/fulfillment
      if (
        event.type === 'checkout.session.completed' ||
        event.type === 'checkout.session.async_payment_succeeded'
      ) {
        const session = event.data.object;

        // Only record when actually settled: 'paid', or 'no_payment_required'
        // ($0 / 100%-off). 'unpaid' = pending async payment — wait for the
        // async_payment_succeeded event (or async_payment_failed → never).
        if (session.payment_status === 'unpaid') {
          return {
            type: event.type,
            pendingReservationId: session.metadata?.reservation_id ?? undefined,
          };
        }

        return buildStripePaidResult(stripe, session, event.type);
      }
      // A refund's STATE changed. `charge.refunded` is emitted when the refund
      // is CREATED, before it is guaranteed to stick; `refund.failed` (and the
      // matching charge.refund.updated) means it did not, and Stripe then
      // reports a SMALLER `amount_refunded`. The event object is the Refund,
      // which does not carry the charge's running total, so re-read the charge
      // and let the sync correct the order downward.
      if (isStripeRefundStateEvent(event.type)) {
        const refund = event.data.object as Stripe.Refund;
        const chargeId =
          typeof refund.charge === 'string'
            ? refund.charge
            : (refund.charge?.id ?? null);
        if (!chargeId) return { type: event.type };
        const charge = await stripe.charges.retrieve(chargeId);
        // The Refund names the PaymentIntent too; the Charge's is preferred
        // because it is the authoritative one for this charge.
        const correlated = charge.payment_intent
          ? charge
          : { ...charge, payment_intent: refund.payment_intent };
        const refundSync = stripeRefundSync(event.id, correlated, true);
        return refundSync
          ? { type: event.type, refundSync }
          : { type: event.type };
      }

      // A refund made anywhere — Stripe Dashboard, the API, or minshop's own
      // button. `amount_refunded` is the charge's CUMULATIVE refunded total, so
      // it is reported as-is and reconciled absolutely: a replayed or
      // out-of-order event then changes nothing, and minshop's own refund plus
      // the webhook it triggers count once between them. Monotonic on purpose:
      // a lower total on THIS event is an out-of-order replay, not a decrease.
      //
      // Scope: Stripe Checkout with ordinary automatic capture produces at most
      // one successful charge per PaymentIntent, so this charge's total is the
      // payment's total. If minshop ever supports multi-capture flows, this must
      // become a sum over stripe.refunds.list({ payment_intent }) instead.
      if (event.type === 'charge.refunded') {
        const refundSync = stripeRefundSync(event.id, event.data.object, false);
        return refundSync
          ? { type: event.type, refundSync }
          : { type: event.type };
      }

      return { type: event.type };
    },

    async refund(
      sessionId: string,
      opts?: { idempotencyKey?: string },
    ) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      const pi =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : (session.payment_intent?.id ?? null);
      if (!pi) {
        throw new Error('No payment intent found for this session');
      }
      const refund = await stripe.refunds.create(
        { payment_intent: pi },
        {
          idempotencyKey:
            opts?.idempotencyKey ?? stripeRefundIdempotencyKey(sessionId),
        },
      );
      return stripeRefundResult(refund);
    },

    // Orders settled before minshop stored the PaymentIntent have only a
    // session id, so a charge.refunded naming that payment can't find them.
    // Stripe can map one to the other, which is what makes those historical
    // orders reconcilable instead of needing a hand-edit of the database.
    async findSessionIdForPayment(providerPaymentId: string): Promise<string | null> {
      const sessions = await stripe.checkout.sessions.list({
        payment_intent: providerPaymentId,
        limit: 1,
      });
      return sessions.data[0]?.id ?? null;
    },
  };
}
