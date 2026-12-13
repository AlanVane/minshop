import type { D1Database } from '@cloudflare/workers-types';
import type {
  PaymentProvider,
  CreateCheckoutParams,
  CheckoutResult,
  WebhookResult,
} from './provider';
import { OPENNODE_CHECKOUT_TTL_SECONDS, RESERVATION_EXPIRY_GRACE_SECONDS } from './provider';
import {
  createPendingPayment,
  getPendingByHash,
  pendingToPaidOrder,
} from './lightning/pending';
import { toMajorUnits } from '../../money';
import { storeI18n } from '../../i18n/index.ts';
import { constantTimeEqual } from '../auth/session.ts';
import { fetchWithTimeout } from '../http/timeout.ts';

/**
 * OpenNode — hosted Lightning checkout (custodial processor). Behaves like Stripe:
 * createCheckout returns a hosted page URL; the webhook reports settlement.
 * OpenNode does its own fiat→BTC conversion, so no rate lookup here.
 *
 * Its webhook can't echo a cart snapshot, so (unlike Stripe) we stash one in
 * pending_payments keyed by the charge id and read it back on settlement.
 * Webhooks are verified by HMAC: `hashed_order == HMAC-SHA256(api_key, id)`.
 * That signature covers only the charge id, so it authenticates the callback but
 * says nothing about the charge's status — the API is authoritative.
 */
const DEFAULT_BASE = 'https://api.opennode.com';

interface OpenNodeCharge {
  id?: string;
  status?: string;
}

async function retrieveCharge(
  base: string,
  apiKey: string,
  chargeId: string,
): Promise<OpenNodeCharge> {
  const res = await fetchWithTimeout(`${base}/v1/charge/${encodeURIComponent(chargeId)}`, {
    headers: { Authorization: apiKey },
  });
  if (!res.ok) throw new Error(`OpenNode charge lookup failed: ${res.status}`);
  const j = (await res.json()) as { data?: OpenNodeCharge };
  if (!j.data) throw new Error('OpenNode: malformed charge response');
  return j.data;
}

/**
 * Re-fetch a charge the webhook never reported. Only OpenNode's own terminal
 * "expired" status releases the inventory hold; processing/unpaid keeps it.
 */
export async function settleOpenNodeCharge(
  db: D1Database,
  apiKey: string,
  baseUrl: string | undefined,
  chargeId: string,
): Promise<WebhookResult> {
  const pending = await getPendingByHash(db, chargeId);
  if (!pending || pending.backend !== 'opennode') return { type: 'opennode.unknown' };
  if (pending.status === 'settled') {
    return {
      type: 'opennode.paid',
      settlePendingPaymentId: chargeId,
      order: pendingToPaidOrder(pending),
    };
  }

  const charge = await retrieveCharge(
    (baseUrl ?? DEFAULT_BASE).replace(/\/+$/, ''),
    apiKey,
    chargeId,
  );
  const status = (charge.status ?? '').toLowerCase();
  if (status === 'paid') {
    return {
      type: 'opennode.paid',
      settlePendingPaymentId: chargeId,
      order: pendingToPaidOrder(pending),
    };
  }
  // expired and failed are terminal non-payments. underpaid is different: the
  // customer's sats may already be with the merchant, so releasing stock and
  // forgetting the charge would lose money. Park it for a human instead.
  if (status === 'underpaid') {
    await db
      .prepare(
        "UPDATE pending_payments SET status = 'review' WHERE payment_hash = ? AND status = 'pending'",
      )
      .bind(chargeId)
      .run();
    return { type: 'opennode.underpaid' };
  }
  if (status === 'expired' || status === 'failed') {
    return { type: `opennode.${status}`, releaseReservationId: pending.public_id };
  }
  return { type: `opennode.${status || 'unknown'}` };
}

async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createOpenNodeProvider(
  db: D1Database,
  apiKey: string,
  baseUrl: string = DEFAULT_BASE,
): PaymentProvider {
  const base = baseUrl.replace(/\/+$/, '');

  return {
    async createCheckout(params: CreateCheckoutParams): Promise<CheckoutResult> {
      const currency = params.lineItems[0]?.currency ?? 'usd';
      // Shipping is charged only when the in-app step already priced it against a
      // submitted address; the hosted OpenNode page cannot collect one.
      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const totalCents =
        params.lineItems.reduce((s, l) => s + l.amountCents * l.quantity, 0) + shippingCents;
      const origin = new URL(params.successUrl).origin;
      const publicId = params.metadata?.public_id ?? crypto.randomUUID();

      const res = await fetchWithTimeout(`${base}/v1/charges`, {
        method: 'POST',
        headers: { Authorization: apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          amount: toMajorUnits(totalCents, currency), // OpenNode wants the fiat main-unit amount (currency-scaled)
          currency: currency.toUpperCase(),
          // Shown on OpenNode's hosted page, so in the store's language.
          description: storeI18n().t('checkout.opennode.description', { ref: publicId.slice(0, 8) }),
          order_id: publicId,
          // Per-provider route so OpenNode is verified as OpenNode even when it
          // ISN'T the store's default rail (the bare /api/webhook route verifies
          // as the DEFAULT provider — would reject an OpenNode callback if e.g.
          // Stripe is default). Matches the Lightning webhook pattern.
          callback_url: `${origin}/api/webhook/opennode`,
          success_url: params.successUrl,
          auto_settle: false,
          ttl: Math.floor(OPENNODE_CHECKOUT_TTL_SECONDS / 60),
        }),
      });
      if (!res.ok) throw new Error(`OpenNode charge failed: ${res.status}`);
      const j = (await res.json()) as {
        data?: { id?: string; hosted_checkout_url?: string };
      };
      const id = j.data?.id;
      const url = j.data?.hosted_checkout_url;
      if (!id || !url) throw new Error('OpenNode: malformed charge response');

      // Stash the cart snapshot — OpenNode's webhook won't return it. The TTL
      // matches the reservation hold (provider TTL + grace) so a lost callback
      // becomes visible to the sweep at the same time stock is due back.
      const expiresAt = new Date(
        Date.now() + (OPENNODE_CHECKOUT_TTL_SECONDS + RESERVATION_EXPIRY_GRACE_SECONDS) * 1000,
      ).toISOString();
      await createPendingPayment(db, {
        publicId,
        paymentHash: id, // charge id is the settlement key for OpenNode
        backend: 'opennode',
        bolt11: null,
        amountSat: null,
        amountTotalCents: totalCents,
        currency,
        email: params.selectedShipping?.email ?? null,
        itemsJson: params.orderItemsJson ?? null,
        shippingCents,
        shippingLabel: params.selectedShipping?.label ?? null,
        shippingWeightGrams: params.selectedShipping?.weightGrams ?? null,
        deliveryMethod: params.selectedShipping?.deliveryMethod ?? null,
        shipAddressJson: params.selectedShipping
          ? JSON.stringify(params.selectedShipping.address)
          : null,
        reservationId: params.metadata?.reservation_id ?? null,
        expiresAt,
      });

      return { url };
    },

    async verifyWebhook(payload: string): Promise<WebhookResult> {
      // OpenNode posts application/x-www-form-urlencoded. Its HMAC signs only the
      // charge id, so a valid body authenticates the TRIGGER, not the status: a
      // leaked (id, hashed_order) pair must not be able to claim an unpaid charge
      // was paid. Re-poll the charge and let OpenNode's API decide — the same
      // authoritative path the stale-charge sweep uses.
      const form = new URLSearchParams(payload);
      const id = form.get('id');
      const hashedOrder = form.get('hashed_order');
      if (!id || !hashedOrder) throw new Error('OpenNode: webhook missing id/hashed_order');

      const expected = await hmacSha256Hex(apiKey, id);
      if (!constantTimeEqual(hashedOrder.toLowerCase(), expected)) {
        throw new Error('OpenNode: bad webhook signature');
      }
      return settleOpenNodeCharge(db, apiKey, base, id);
    },
    // No refund: OpenNode refunds require a payout address — handle off-platform.
  };
}
