import type { D1Database } from "@cloudflare/workers-types";
import { minorUnitsPerMajor } from "../../money";
import {
  createPendingPayment,
  getPendingByHash,
  markPendingExpired,
  pendingToPaidOrder,
  type PendingPayment,
} from "./lightning/pending";
import { PAYSTACK_CHECKOUT_TTL_SECONDS } from "./provider";
import type {
  CheckoutResult,
  CreateCheckoutParams,
  PaymentProvider,
  WebhookResult,
} from "./provider";
import { fetchWithTimeout } from '../http/timeout.ts';

/**
 * Paystack — hosted checkout for Nigerian, Ghanaian, South African, Kenyan,
 * Ivorian and USD-enabled merchants. Same hosted-redirect shape as SumUp, but
 * Paystack only emits `charge.success` webhooks, so abandoned/failed checkouts
 * are reconciled by the cron sweep through `/transaction/verify`.
 *
 * Amounts are Paystack subunits: the lowest unit of the currency, except XOF
 * which has no ISO subunit yet Paystack still expects the amount × 100.
 *
 * Webhooks carry two possible signatures:
 * - `Paystack-Signature: t=…,v1=<key id>:<hex>` (preferred, replay-protected),
 *   HMAC-SHA512 of `t.body` with the `whsec_…` signing secret.
 * - legacy `x-paystack-signature`, HMAC-SHA512 of the raw body with the secret
 *   key. We accept either; the new header is used when its secret is configured.
 *
 * Settlement authority is `/transaction/verify`, never the webhook body: the
 * webhook is a nudge and its amount/currency are checked against the pending row.
 */
const DEFAULT_BASE = "https://api.paystack.co";

/** Currencies Paystack can process. XOF has no ISO subunit but is still ×100. */
export const PAYSTACK_CURRENCIES = [
  "NGN",
  "USD",
  "GHS",
  "ZAR",
  "KES",
  "XOF",
] as const;

/** Minimum charge in Paystack subunits (not store minor units). */
const MINIMUM_SUBUNITS: Readonly<Record<string, number>> = {
  GHS: 10,
  KES: 300,
  NGN: 5000,
  USD: 200,
  XOF: 100,
  ZAR: 100,
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ENCODER = new TextEncoder();

export interface PaystackConfig {
  secretKey: string;
  /** `whsec_…` from the dashboard; enables the modern timestamped header. */
  webhookSecret?: string;
  /** Override API base (tests); default https://api.paystack.co */
  apiBase?: string;
}

export interface PaystackTransaction {
  id?: number | string;
  status?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  customer?: { email?: string | null } | null;
}

export function paystackSupportsCurrency(currency: string): boolean {
  return (PAYSTACK_CURRENCIES as readonly string[]).includes(
    currency.toUpperCase(),
  );
}

export function assertPaystackCurrency(currency: string): void {
  if (!paystackSupportsCurrency(currency)) {
    throw new Error(
      `Paystack does not support ${currency.toUpperCase()}; use NGN, GHS, ZAR, KES, USD or XOF.`,
    );
  }
}

/**
 * Store minor units -> Paystack subunits. Two-decimal currencies are unchanged;
 * XOF (zero ISO decimals) must still be multiplied by 100.
 */
export function paystackAmount(cents: number, currency: string): number {
  return cents * (100 / minorUnitsPerMajor(currency));
}

/** Exported for unit tests — amount with Paystack's per-currency minimum. */
export function paystackChargeAmount(
  totalCents: number,
  currency: string,
): number {
  const code = currency.toUpperCase();
  assertPaystackCurrency(code);
  const amount = paystackAmount(totalCents, code);
  const minimum = MINIMUM_SUBUNITS[code] ?? 0;
  if (!Number.isSafeInteger(amount) || amount < minimum) {
    throw new Error(
      `Paystack requires at least ${minimum} ${code} subunits for this checkout.`,
    );
  }
  return amount;
}

export function normalizePaystackReference(reference: string): string {
  return reference.trim().toLowerCase();
}

/** Paystack references accept alphanumerics, `-`, `.`, `=` only. */
export function paystackReference(publicId: string): string {
  const reference = publicId.replace(/_/g, "-").toLowerCase();
  if (!/^[a-z0-9.=-]+$/.test(reference) || reference.length > 100) {
    throw new Error("Paystack reference contains unsupported characters.");
  }
  return reference;
}

async function hmacVerify(
  message: string,
  hexSignature: string,
  secret: string,
): Promise<boolean> {
  if (!/^[0-9a-f]{128}$/i.test(hexSignature)) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      ENCODER.encode(secret),
      { name: "HMAC", hash: "SHA-512" },
      false,
      ["verify"],
    );
    const bytes = Uint8Array.from(
      hexSignature.toLowerCase().match(/../g)!,
      (byte) => Number.parseInt(byte, 16),
    );
    return await crypto.subtle.verify(
      "HMAC",
      key,
      bytes,
      ENCODER.encode(message),
    );
  } catch {
    return false;
  }
}

/**
 * Verify either Paystack signature scheme. Exported for unit tests.
 * The modern header needs its `whsec_…` secret; when it is absent we fall back
 * to the legacy header, which is still sent while the secret key exists.
 */
export async function verifyPaystackWebhookSignature(
  payload: string,
  headers: Headers,
  secretKey: string,
  webhookSecret?: string,
): Promise<boolean> {
  const modern = headers.get("paystack-signature");
  if (modern && webhookSecret) {
    const fields = modern.split(",").map((field) => field.trim());
    const timestamps = fields.filter((field) => /^t=\d+$/.test(field));
    if (timestamps.length === 1) {
      const timestamp = timestamps[0].slice(2);
      if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) <= 300) {
        const signatures = fields
          .filter((field) => field.startsWith("v1="))
          .map((field) => {
            const value = field.slice(3);
            return value.includes(":")
              ? value.slice(value.indexOf(":") + 1)
              : value;
          });
        for (const signature of signatures) {
          if (
            await hmacVerify(
              `${timestamp}.${payload}`,
              signature,
              webhookSecret,
            )
          ) {
            return true;
          }
        }
      }
    }
  }

  const legacy = headers.get("x-paystack-signature");
  if (legacy) return hmacVerify(payload, legacy, secretKey);
  return false;
}

/** Authoritative status/amount/currency/reference gate before settlement. */
export function assertExpectedPaystackTransaction(
  expected: { reference: string; amount_total_cents: number; currency: string },
  transaction: PaystackTransaction,
): void {
  const status = transaction.status ?? "";
  if (status !== "success") {
    throw new Error(`Paystack transaction is ${status || "unknown"}.`);
  }
  if (
    !transaction.reference ||
    normalizePaystackReference(transaction.reference) !==
      normalizePaystackReference(expected.reference)
  ) {
    throw new Error(
      "Paystack transaction reference does not match the pending checkout.",
    );
  }
  const amount = Number(transaction.amount);
  const wantAmount = paystackChargeAmount(
    expected.amount_total_cents,
    expected.currency,
  );
  if (!Number.isSafeInteger(amount) || amount !== wantAmount) {
    throw new Error(
      "Paystack transaction amount does not match the pending checkout.",
    );
  }
  if (
    !transaction.currency ||
    transaction.currency.toUpperCase() !== expected.currency.toUpperCase()
  ) {
    throw new Error(
      "Paystack transaction currency does not match the pending checkout.",
    );
  }
}

function baseUrl(config: PaystackConfig): string {
  return (config.apiBase || DEFAULT_BASE).replace(/\/+$/, "");
}

async function paystackFetch<T>(
  config: PaystackConfig,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${config.secretKey}`);
  if (init.body != null) headers.set("content-type", "application/json");
  const response = await fetchWithTimeout(`${baseUrl(config)}${path}`, {
    ...init,
    headers,
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error(`Paystack ${path} failed (${response.status}): ${detail}`);
  }
  const result = (await response.json()) as {
    status?: boolean;
    message?: string;
    data?: T;
  };
  if (result.status !== true || result.data == null) {
    throw new Error(
      `Paystack rejected the request: ${result.message ?? "unknown error"}`,
    );
  }
  return result.data;
}

export async function retrievePaystackTransaction(
  config: PaystackConfig,
  reference: string,
): Promise<PaystackTransaction> {
  return paystackFetch<PaystackTransaction>(
    config,
    `/transaction/verify/${encodeURIComponent(reference)}`,
  );
}

function paidResult(
  pending: PendingPayment,
  transaction: PaystackTransaction,
): WebhookResult {
  const order = pendingToPaidOrder(pending);
  const email = transaction.customer?.email ?? null;
  if (!order.email && email) order.email = email;
  return {
    type: "paystack.paid",
    settlePendingPaymentId: pending.payment_hash,
    order: {
      ...order,
      providerPaymentId: String(transaction.id ?? pending.payment_hash),
    },
  };
}

/**
 * Re-fetch a Paystack transaction and normalize it. Used by the webhook and the
 * cron sweep. `abandoned`/`reversed` release the reservation; `failed`,
 * `ongoing`, `pending` and `processing` stay held for another sweep.
 */
export async function settlePaystackTransaction(
  db: D1Database,
  config: PaystackConfig,
  reference: string,
): Promise<WebhookResult> {
  const normalized = normalizePaystackReference(reference);
  const pending = await getPendingByHash(db, normalized);
  if (!pending || pending.backend !== "paystack") {
    return { type: "paystack.unknown" };
  }
  if (pending.status === "settled") {
    return {
      type: "paystack.paid",
      settlePendingPaymentId: normalized,
      order: pendingToPaidOrder(pending),
    };
  }

  const transaction = await retrievePaystackTransaction(config, normalized);
  const status = transaction.status ?? "";
  if (status !== "success") {
    const release = status === "abandoned" || status === "reversed";
    return {
      type: `paystack.${status || "unknown"}`,
      ...(release ? { releaseReservationId: pending.public_id } : {}),
    };
  }

  assertExpectedPaystackTransaction(
    {
      reference: normalized,
      amount_total_cents: pending.amount_total_cents,
      currency: pending.currency,
    },
    transaction,
  );
  return paidResult(pending, transaction);
}

export function createPaystackProvider(
  db: D1Database,
  config: PaystackConfig,
): PaymentProvider {
  return {
    async createCheckout(
      params: CreateCheckoutParams,
    ): Promise<CheckoutResult> {
      const currencies = new Set(
        params.lineItems.map((line) => line.currency.toUpperCase()),
      );
      if (currencies.size !== 1) {
        throw new Error("Paystack checkout requires a single currency.");
      }
      const currency = [...currencies][0] ?? "";
      assertPaystackCurrency(currency);

      const email = (
        params.customerEmail ??
        params.selectedShipping?.email ??
        ""
      ).trim();
      if (!EMAIL_RE.test(email)) {
        throw new Error("Paystack checkout requires a valid customer email.");
      }

      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const totalCents =
        params.lineItems.reduce(
          (sum, line) => sum + line.amountCents * line.quantity,
          0,
        ) + shippingCents;
      const amount = paystackChargeAmount(totalCents, currency);

      const publicId = params.metadata?.public_id ?? crypto.randomUUID();
      const reference = paystackReference(publicId);
      const expiresAt = new Date(
        Date.now() + PAYSTACK_CHECKOUT_TTL_SECONDS * 1000,
      ).toISOString();

      // Write the pending row BEFORE creating the transaction. Paystack's
      // reference is ours, so a slow or failed initialization can never leave a
      // payable transaction without a settlement row.
      await createPendingPayment(db, {
        publicId,
        paymentHash: reference,
        backend: "paystack",
        bolt11: null,
        amountSat: null,
        amountTotalCents: totalCents,
        currency,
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

      try {
        const initialized = await paystackFetch<{
          authorization_url?: string;
          reference?: string;
        }>(config, "/transaction/initialize", {
          method: "POST",
          body: JSON.stringify({
            email,
            amount: String(amount),
            currency,
            reference,
            callback_url: params.successUrl,
            metadata: {
              public_id: publicId,
              reservation_id: params.metadata?.reservation_id ?? publicId,
              cancel_action: params.cancelUrl,
            },
          }),
        });
        if (!initialized.authorization_url) {
          throw new Error("Paystack returned no checkout URL.");
        }
        if (
          initialized.reference &&
          normalizePaystackReference(initialized.reference) !== reference
        ) {
          throw new Error(
            "Paystack returned a different transaction reference.",
          );
        }
        const rawUrl = /^https?:\/\//i.test(initialized.authorization_url)
          ? initialized.authorization_url
          : `https://${initialized.authorization_url}`;
        const checkout = new URL(rawUrl);
        if (
          checkout.protocol !== "https:" ||
          checkout.hostname !== "checkout.paystack.com"
        ) {
          throw new Error("Paystack returned an unexpected checkout URL.");
        }
        return { url: checkout.href };
      } catch (error) {
        await markPendingExpired(db, reference);
        throw error;
      }
    },

    async verifyWebhook(
      payload: string,
      headers: Headers,
    ): Promise<WebhookResult> {
      if (
        !(await verifyPaystackWebhookSignature(
          payload,
          headers,
          config.secretKey,
          config.webhookSecret,
        ))
      ) {
        throw new Error("Invalid Paystack webhook signature.");
      }

      let event: { event?: string; data?: { reference?: string } };
      try {
        event = JSON.parse(payload) as {
          event?: string;
          data?: { reference?: string };
        };
      } catch {
        throw new Error("Paystack webhook payload is not JSON.");
      }

      const eventName = event.event ?? "";
      if (eventName !== "charge.success") {
        return { type: `paystack.${eventName || "ignored"}` };
      }
      const reference = event.data?.reference;
      if (typeof reference !== "string" || !reference.trim()) {
        return { type: "paystack.unknown" };
      }
      // The signed body is only a nudge; the verify endpoint is the authority.
      return settlePaystackTransaction(db, config, reference);
    },

    async refund(providerSessionId: string): Promise<void> {
      await paystackFetch(config, "/refund", {
        method: "POST",
        body: JSON.stringify({
          transaction: providerSessionId,
          // Idempotent retry: the same refund reference cannot create a second
          // refund if the first request timed out after Paystack accepted it.
          reference: `refund-${providerSessionId}`.slice(0, 64),
        }),
      });
    },
  };
}
