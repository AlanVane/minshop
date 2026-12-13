import type { D1Database } from "@cloudflare/workers-types";
import type {
  PaymentProvider,
  CreateCheckoutParams,
  CheckoutResult,
  WebhookResult,
} from "./provider";
import { CHIP_CHECKOUT_TTL_SECONDS } from "./provider";
import {
  createPendingPayment,
  getPendingByHash,
  pendingToPaidOrder,
  type PendingPayment,
} from "./lightning/pending";
import { fetchWithTimeout } from '../http/timeout.ts';

/**
 * CHIP Collect (chip-in.asia) — hosted checkout for Malaysian payments (FPX,
 * cards, e-wallets, DuitNow QR). Same shape as SumUp: createCheckout returns a
 * hosted page URL; the webhook reports settlement. CHIP's webhook can't echo a
 * cart snapshot, so the snapshot lives in pending_payments keyed by the CHIP
 * purchase id.
 *
 * API facts this adapter depends on (docs.chip-in.asia, verified 2026-12):
 * - Base https://gate.chip-in.asia/api/v1; paths are plural with a trailing
 *   slash. Auth is `Authorization: Bearer <secret key>` plus a Brand ID.
 * - Amounts are integer minor units (sen for MYR). CHIP computes the total
 *   from products[].price * quantity.
 * - The redirect fields are TOP LEVEL on POST /purchases/, alongside brand_id
 *   and client — not inside `purchase`. Nested values are silently ignored.
 * - Webhook payload is the Purchase object plus a top-level `event_type`.
 *   `X-Signature` is base64 RSA PKCS#1 v1.5 over SHA-256 of the RAW body,
 *   verified with the WEBHOOK's public key (`Webhook.public_key`), not the
 *   merchant-level GET /public_key/ key used by per-purchase success callbacks.
 */
const DEFAULT_BASE = "https://gate.chip-in.asia/api/v1";

export interface ChipConfig {
  apiKey: string;
  brandId: string;
  /** PEM of the webhook's public key (per webhook, from Webhook.public_key). */
  webhookPublicKey?: string;
  /** Override API base (tests / staging); default https://gate.chip-in.asia/api/v1 */
  apiBase?: string;
}

export interface ChipPurchase {
  id?: string;
  status?: string;
  event_type?: string;
  checkout_url?: string;
  client?: { email?: string | null } | null;
  purchase?: { currency?: string; total?: number } | null;
  /** Defensive: some integrations wrap the Purchase in `data`. */
  data?: unknown;
}

/** CHIP statuses that mean the money is captured. */
const PAID_STATUSES = new Set(["paid", "cleared", "settled"]);
/** CHIP statuses that mean the purchase can never be paid. */
const RELEASE_STATUSES = new Set(["expired", "cancelled"]);

function baseUrl(config: ChipConfig): string {
  return (config.apiBase || DEFAULT_BASE).replace(/\/+$/, "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\\n/g, "\n")
    .replace(/\s+/g, "");
  const raw = atob(body);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer as ArrayBuffer;
}

/** Verify CHIP's RSA PKCS#1 v1.5 / SHA-256 signature over the raw body. */
export async function verifyChipSignature(
  payload: string,
  signature: string,
  publicKeyPem: string,
): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "spki",
      pemToArrayBuffer(publicKeyPem),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const sig = Uint8Array.from(atob(signature.trim()), (c) => c.charCodeAt(0));
    return await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      sig,
      new TextEncoder().encode(payload),
    );
  } catch {
    return false;
  }
}

/** What a CHIP event means for our pending payment. Pure — unit-testable. */
export type ChipEventAction =
  { kind: "paid" } | { kind: "release" } | { kind: "other" };

function isPaidStatus(status: string | undefined): boolean {
  return status != null && PAID_STATUSES.has(status);
}

/**
 * `purchase.payment_failure` is deliberately a no-op: CHIP leaves the purchase
 * payable so the buyer can retry with another method. Releasing the stock hold
 * here would let that retry oversell. The expiry sweep cancels the purchase at
 * the hold's TTL instead.
 */
export function classifyChipEvent(
  eventType: string,
  status?: string,
): ChipEventAction {
  if (
    (eventType === "purchase.paid" ||
      eventType === "purchase.captured" ||
      eventType === "purchase.settled") &&
    isPaidStatus(status)
  ) {
    return { kind: "paid" };
  }
  if (eventType === "purchase.expired" || eventType === "purchase.cancelled") {
    return { kind: "release" };
  }
  return { kind: "other" };
}

/** CHIP is a Malaysia-local rail: it only accepts MYR. */
export function assertChipCurrency(currency: string): void {
  if (currency.toUpperCase() !== "MYR") {
    throw new Error("CHIP only accepts MYR; set the store currency to MYR.");
  }
}

/** Authoritative amount/currency/status gate before settlement. */
export function assertExpectedChipPurchase(
  expected: { amount_total_cents: number; currency: string },
  purchase: ChipPurchase,
): void {
  const status = purchase.status ?? "";
  if (!isPaidStatus(status))
    throw new Error(`CHIP purchase is ${status || "unknown"}.`);
  const details = purchase.purchase;
  if (!details || details.total == null || !details.currency) {
    throw new Error("CHIP purchase is missing total/currency.");
  }
  const total = Number(details.total);
  if (!Number.isInteger(total) || total !== expected.amount_total_cents) {
    throw new Error("CHIP purchase total does not match the reserved order.");
  }
  if (details.currency.toUpperCase() !== expected.currency.toUpperCase()) {
    throw new Error(
      "CHIP purchase currency does not match the reserved order.",
    );
  }
}

/** The documented webhook payload is the Purchase itself; tolerate a data wrapper. */
function payloadPurchase(root: ChipPurchase): ChipPurchase {
  const data = root.data;
  return data && typeof data === "object" ? (data as ChipPurchase) : root;
}

function paidResult(
  pending: PendingPayment,
  purchase: ChipPurchase,
): WebhookResult {
  const order = pendingToPaidOrder(pending);
  // CHIP can collect the buyer's email on its hosted page when checkout had
  // none (digital-only orders). Backfill it for the confirmation email.
  const email = purchase.client?.email ?? null;
  if (!order.email && email) order.email = email;
  return {
    type: "chip.paid",
    settlePendingPaymentId: pending.payment_hash,
    order,
  };
}

async function chipFetch<T>(
  config: ChipConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${config.apiKey}`);
  if (init.body != null) headers.set("content-type", "application/json");
  const response = await fetchWithTimeout(`${baseUrl(config)}${path}`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`CHIP ${path} failed (${response.status}): ${detail}`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function retrieveChipPurchase(
  config: ChipConfig,
  purchaseId: string,
): Promise<ChipPurchase> {
  return chipFetch<ChipPurchase>(
    config,
    `/purchases/${encodeURIComponent(purchaseId)}/`,
  );
}

/** Cancel a still-payable purchase so a late payment cannot land after our hold. */
export async function cancelChipPurchase(
  config: ChipConfig,
  purchaseId: string,
): Promise<void> {
  await chipFetch(
    config,
    `/purchases/${encodeURIComponent(purchaseId)}/cancel/`,
    {
      method: "POST",
      body: "{}",
    },
  );
}

/**
 * Re-fetch a purchase and settle or release it. Used by the cron sweep; the
 * webhook is the primary signal and both paths share this authority.
 *
 * `cancelUnpaid` is for the sweep: at the reservation's TTL, a purchase CHIP
 * still considers payable must be cancelled before stock is released, or a
 * buyer could pay afterwards and oversell. A cancel that loses the race with a
 * payment re-reads and settles instead of throwing.
 */
export async function settleChipPurchase(
  db: D1Database,
  config: ChipConfig,
  purchaseId: string,
  options: { cancelUnpaid?: boolean } = {},
): Promise<WebhookResult> {
  const pending = await getPendingByHash(db, purchaseId);
  if (!pending) return { type: "chip.unknown" };
  if (pending.status === "settled") {
    return {
      type: "chip.paid",
      settlePendingPaymentId: purchaseId,
      order: pendingToPaidOrder(pending),
    };
  }

  const purchase = await retrieveChipPurchase(config, purchaseId);
  const status = purchase.status ?? "";
  if (isPaidStatus(status)) {
    assertExpectedChipPurchase(pending, purchase);
    return paidResult(pending, purchase);
  }
  if (RELEASE_STATUSES.has(status)) {
    return {
      type: `chip.${status}`,
      releaseReservationId: pending.public_id,
    };
  }
  if (!options.cancelUnpaid) {
    // Buyer may still be on the pay page; leave the hold alone until the sweep.
    return { type: `chip.${status || "unknown"}` };
  }

  try {
    await cancelChipPurchase(config, purchaseId);
  } catch (error) {
    const latest = await retrieveChipPurchase(config, purchaseId).catch(
      () => null,
    );
    if (latest && isPaidStatus(latest.status)) {
      assertExpectedChipPurchase(pending, latest);
      return paidResult(pending, latest);
    }
    throw error;
  }
  // The cancel itself can lose the race: CHIP may report success while a
  // payment that landed first is already captured. Re-read once so a paid
  // purchase settles instead of releasing a hold the buyer has paid for. A
  // failed re-read stays on the release path — the cancel did succeed.
  const latest = await retrieveChipPurchase(config, purchaseId).catch(
    () => null,
  );
  if (latest && isPaidStatus(latest.status)) {
    assertExpectedChipPurchase(pending, latest);
    return paidResult(pending, latest);
  }
  return {
    type: `chip.${status || "unknown"}.cancelled`,
    releaseReservationId: pending.public_id,
  };
}

export function createChipProvider(
  db: D1Database,
  config: ChipConfig,
): PaymentProvider {
  return {
    async createCheckout(
      params: CreateCheckoutParams,
    ): Promise<CheckoutResult> {
      const currencies = new Set(
        params.lineItems.map((line) => line.currency.toUpperCase()),
      );
      if (currencies.size !== 1)
        throw new Error("CHIP checkout requires a single currency.");
      const currency = [...currencies][0] ?? "MYR";
      assertChipCurrency(currency);

      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const totalCents =
        params.lineItems.reduce(
          (sum, line) => sum + line.amountCents * line.quantity,
          0,
        ) + shippingCents;
      const publicId = params.metadata?.public_id ?? crypto.randomUUID();
      const email = params.customerEmail ?? params.selectedShipping?.email ?? null;

      // CHIP totals products only; shipping must be a named line so the buyer
      // sees it and CHIP's total matches the reservation.
      const products: Array<{ name: string; price: number; quantity: string }> =
        params.lineItems.map((line) => ({
          name: line.name,
          price: line.amountCents,
          quantity: String(line.quantity),
        }));
      if (params.selectedShipping) {
        products.push({
          name: params.selectedShipping.label,
          price: shippingCents,
          quantity: "1",
        });
      }

      const purchase = await chipFetch<ChipPurchase>(config, "/purchases/", {
        method: "POST",
        body: JSON.stringify({
          client: email ? { email } : {},
          purchase: {
            currency: "MYR",
            products,
            // When checkout has no email (digital-only cart), ask CHIP to
            // collect it before payment; the webhook carries it back.
            ...(email ? {} : { request_client_details: ["email"] }),
          },
          brand_id: config.brandId,
          // TOP LEVEL: nested inside `purchase` these are silently ignored.
          success_redirect: params.successUrl,
          failure_redirect: params.cancelUrl,
          cancel_redirect: params.cancelUrl,
        }),
      });

      const id = purchase.id;
      const url = purchase.checkout_url;
      if (!id || !url) throw new Error("CHIP returned no checkout URL.");

      const expiresAt = new Date(
        Date.now() + CHIP_CHECKOUT_TTL_SECONDS * 1000,
      ).toISOString();
      await createPendingPayment(db, {
        publicId,
        paymentHash: id,
        backend: "chip",
        bolt11: null,
        amountSat: null,
        amountTotalCents: totalCents,
        currency: "MYR",
        email,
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

    async verifyWebhook(
      payload: string,
      headers: Headers,
    ): Promise<WebhookResult> {
      const signature = headers.get("x-signature");
      if (!signature) throw new Error("CHIP: missing X-Signature header.");
      const webhookPublicKey = config.webhookPublicKey;
      if (!webhookPublicKey) {
        throw new Error("CHIP: webhook public key is not configured.");
      }
      if (!(await verifyChipSignature(payload, signature, webhookPublicKey))) {
        throw new Error("CHIP: bad webhook signature.");
      }

      let root: ChipPurchase;
      try {
        root = JSON.parse(payload) as ChipPurchase;
      } catch {
        throw new Error("CHIP: webhook payload is not JSON.");
      }
      const data = payloadPurchase(root);
      const purchaseId = data.id;
      if (!purchaseId)
        throw new Error("CHIP: webhook is missing the purchase id.");

      const eventType = root.event_type ?? data.event_type ?? "";
      const status = data.status;
      if (eventType === "purchase.paid" && !isPaidStatus(status)) {
        // A paid event whose payload is not paid means our parse is wrong or
        // the payload is malformed. Fail loudly so CHIP retries and logs show it.
        throw new Error(
          `CHIP purchase.paid carried status ${status ?? "missing"}.`,
        );
      }

      const action = classifyChipEvent(eventType, status);
      if (action.kind === "paid") {
        const pending = await getPendingByHash(db, purchaseId);
        if (!pending) return { type: "chip.paid.unknown" };
        assertExpectedChipPurchase(pending, data);
        return paidResult(pending, data);
      }
      if (action.kind === "release") {
        const pending = await getPendingByHash(db, purchaseId);
        return {
          type: `chip.${eventType}`,
          releaseReservationId: pending?.public_id,
        };
      }
      return { type: `chip.${eventType || "unknown"}` };
    },

    // Refunds stay in the CHIP portal for v1: refund-sync needs the
    // payment.refunded event shape verified against a real refund. The port's
    // refund is optional, and callers already handle its absence.
  };
}
