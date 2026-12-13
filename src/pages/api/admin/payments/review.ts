import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { releaseInventoryReservation } from "../../../../features/orders/reservations.ts";
import { recordPaidWebhookOrder } from "../../../../features/orders/recordWebhook.ts";
import {
  getPendingByHash,
  markPendingReviewed,
  pendingToPaidOrder,
} from "../../../../features/payments/lightning/pending.ts";
import { getStoreSettings } from "../../../../features/settings/db.ts";
import { parseUnderpaidReceivedCents } from "../../../../features/payments/underpaid.ts";

export const prerender = false;

/**
 * Resolve a provider charge the sweep parked for human review (today: OpenNode
 * underpaid). Two explicit outcomes, never automatic:
 *  - release: the merchant refunded the partial payment off-platform; free the
 *    reservation and close the review;
 *  - accept: absorb the shortfall and record the order at the amount actually
 *    received. The line-item mismatch remains visible on the order.
 */
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  const { t } = locals.i18n;
  const form = await request.formData();
  const paymentHash = String(form.get("payment_hash") ?? "").trim();
  const action = String(form.get("_action") ?? "");
  const fail = (message: string) =>
    redirect(`/admin/orders?error=${encodeURIComponent(message)}`, 303);
  const done = (message: string) =>
    redirect(`/admin/orders?notice=${encodeURIComponent(message)}`, 303);

  const row = paymentHash ? await getPendingByHash(env.DB, paymentHash) : null;
  if (!row || row.status !== "review") {
    return fail(t("adminOrders.underpaid.notFound"));
  }

  if (action === "release") {
    if (row.reservation_id) {
      const released = await releaseInventoryReservation(
        env.DB,
        row.reservation_id,
      );
      if (!released) {
        // Already settled or released: do not close the review blindly.
        return fail(t("adminOrders.underpaid.releaseFailed"));
      }
    }
    const marked = await markPendingReviewed(env.DB, paymentHash, "refunded");
    if (!marked) return fail(t("adminOrders.underpaid.notFound"));
    return done(t("adminOrders.underpaid.released"));
  }

  if (action === "accept") {
    const received = parseUnderpaidReceivedCents(
      String(form.get("received") ?? ""),
      row.currency,
      row.amount_total_cents,
    );
    if (received === null) {
      return fail(t("adminOrders.underpaid.invalidAmount"));
    }
    const settings = await getStoreSettings(env.DB);
    await recordPaidWebhookOrder(
      {
        type: "opennode.paid",
        settlePendingPaymentId: row.payment_hash,
        order: {
          ...pendingToPaidOrder(row),
          amountTotalCents: received,
        },
      },
      new URL(request.url).origin,
      "opennode",
      settings,
    );
    return done(t("adminOrders.underpaid.accepted"));
  }

  return fail(t("adminOrders.underpaid.notFound"));
};
