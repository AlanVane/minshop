/**
 * Pull Click & Drop print/despatch state into minshop fulfillment.
 *
 * C&D has no outbound webhook for custom API keys — Shopify-style channels are
 * updated by Royal Mail. We poll GET /orders/{id} from Admin and the cron.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { enI18n, type I18n } from "../../i18n/core.ts";
import { deliverOrderNotifications } from "../email/outbox.ts";
import { shouldSendCustomerOrderEmail } from "../email/orderPolicy.ts";
import { getEmailProvider } from "../email";
import { fulfillOrder, getOrder, type Order } from "../orders/db.ts";
import { listRemainingOrderItems, listShipments } from "../shipments/db.ts";
import { getStoreSettings } from "../settings/db.ts";
import {
  clickDropLooksDespatched,
  fetchClickDropOrder,
  type ClickDropRemoteStatus,
} from "./clickDrop.ts";
import {
  clearClickDropSyncDead,
  listOrdersAwaitingClickDropSync,
  markClickDropSyncDead,
  recordClickDropSyncAttempt,
} from "./clickDropSyncStore.ts";

export type ClickDropSyncOutcome =
  | {
      status: "fulfilled";
      trackingNumber: string | null;
      remote: ClickDropRemoteStatus;
    }
  | { status: "pending"; remote: ClickDropRemoteStatus }
  | { status: "already_fulfilled" }
  | { status: "skipped"; reason: string }
  | { status: "error"; error: string; uncertain?: boolean };

/**
 * Fulfill one order from its C&D remote status when despatched/printed.
 * Idempotent: already-fulfilled orders are a no-op.
 */
export async function syncOneClickDropOrder(
  db: D1Database,
  apiKey: string,
  order: Order,
  opts?: { origin?: string | null; i18n?: I18n; manual?: boolean },
): Promise<ClickDropSyncOutcome> {
  const i18n = opts?.i18n ?? enI18n;
  if (order.fulfillment_status === "fulfilled") {
    return { status: "already_fulfilled" };
  }
  if (order.click_drop_order_id == null) {
    return {
      status: "skipped",
      reason: i18n.t("adminOrders.clickDrop.skippedNotPushed"),
    };
  }
  // Cancelled packages are history, not packages. Counting them would make a
  // repacked order look multi-package or partially packed forever, so the push
  // action would allow it while the cron sync never fulfills it.
  const shipments = (await listShipments(db, order.id)).filter(
    (shipment) => shipment.status !== "cancelled",
  );
  if (shipments.length > 1) {
    await recordClickDropSyncAttempt(db, order.id, { manual: opts?.manual });
    return {
      status: "skipped",
      reason: i18n.t("adminOrders.clickDrop.skippedMultiPackage"),
    };
  }
  if (
    shipments.length === 1 &&
    (await listRemainingOrderItems(db, order.id)).length > 0
  ) {
    await recordClickDropSyncAttempt(db, order.id, { manual: opts?.manual });
    return {
      status: "skipped",
      reason: i18n.t("adminOrders.clickDrop.skippedPartiallyPacked"),
    };
  }
  if (order.status !== "paid") {
    return {
      status: "skipped",
      reason: i18n.t("adminOrders.clickDrop.skippedNotPaid"),
    };
  }

  const remote = await fetchClickDropOrder(
    apiKey,
    order.click_drop_order_id,
    i18n,
  );
  if (!remote.ok) {
    if (remote.notFound) {
      // The order was deleted in the C&D dashboard. Retrying can never succeed,
      // and leaving it in the cron list starves every later order behind it.
      await markClickDropSyncDead(db, order.id);
      return {
        status: "skipped",
        reason: i18n.t("adminOrders.clickDrop.syncDead", {
          id: order.click_drop_order_id,
        }),
      };
    }
    // Back off too: an outage that leaves the oldest rows in the queue must not
    // keep them eligible every sweep while later pushes wait behind them.
    await recordClickDropSyncAttempt(db, order.id, { manual: opts?.manual });
    return {
      status: "error",
      error: remote.error,
      uncertain: remote.uncertain,
    };
  }

  // A lookup that succeeds proves an earlier 404 was stale: the API route
  // recovered, or the remote order came back. Resume the cron instead of
  // leaving a recovered order parked forever behind its dead marker.
  await clearClickDropSyncDead(db, order.id);

  if (!clickDropLooksDespatched(remote.value)) {
    await recordClickDropSyncAttempt(db, order.id, { manual: opts?.manual });
    return { status: "pending", remote: remote.value };
  }

  const tracking = remote.value.trackingNumber;
  const fulfilled = await fulfillOrder(db, order.id, "royal_mail", tracking);
  if (!fulfilled) {
    // Race with a label purchase or concurrent sync.
    const again = await getOrder(db, order.id);
    if (again?.fulfillment_status === "fulfilled") {
      return { status: "already_fulfilled" };
    }
    await recordClickDropSyncAttempt(db, order.id, { manual: opts?.manual });
    return {
      status: "error",
      error: i18n.t("adminOrders.clickDrop.fulfillRace"),
    };
  }

  // fulfillOrder queues the shipped notice (per-package when a shipment exists,
  // the legacy fixed kind for pickup/digital).
  const origin = opts?.origin?.trim() || null;
  if (origin) {
    try {
      const settings = await getStoreSettings(db);
      const fresh = await getOrder(db, order.id);
      if (
        fresh?.email &&
        shouldSendCustomerOrderEmail(fresh.payment_method) &&
        (await getEmailProvider(settings))
      ) {
        await deliverOrderNotifications(db, order.id, origin, settings);
      }
    } catch (err) {
      console.error(
        "Click & Drop sync: shipped-notification delivery failed:",
        err,
      );
    }
  }

  return {
    status: "fulfilled",
    trackingNumber: tracking,
    remote: remote.value,
  };
}

export interface ClickDropSweepResult {
  checked: number;
  fulfilled: number;
  pending: number;
  errors: number;
}

/** Cron / batch: sync up to `limit` awaiting orders. */
export async function syncPendingClickDropOrders(
  db: D1Database,
  apiKey: string,
  opts?: { limit?: number; origin?: string | null },
): Promise<ClickDropSweepResult> {
  const orders = await listOrdersAwaitingClickDropSync(db, opts?.limit ?? 25);
  const result: ClickDropSweepResult = {
    checked: 0,
    fulfilled: 0,
    pending: 0,
    errors: 0,
  };
  for (const order of orders) {
    result.checked += 1;
    const outcome = await syncOneClickDropOrder(db, apiKey, order, {
      origin: opts?.origin,
    });
    if (outcome.status === "fulfilled") result.fulfilled += 1;
    else if (
      outcome.status === "pending" ||
      outcome.status === "already_fulfilled"
    ) {
      if (outcome.status === "pending") result.pending += 1;
    } else if (outcome.status === "error") result.errors += 1;
  }
  return result;
}
