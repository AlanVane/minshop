/**
 * Human-facing fulfilment labels for physical merchandise.
 *
 * Storage stays binary (`unfulfilled` | `fulfilled`). Display depends on how
 * the order should leave the shop: local pickup vs postage. Useful for members'
 * clubs and local groups that offer collection alongside shipping.
 */
import { enI18n, type I18n } from "../../i18n/core.ts";

export function fulfillmentStatusLabel(
  fulfillmentStatus: string,
  deliveryMethod: string | null | undefined,
  i18n: I18n = enI18n,
): string {
  const done = fulfillmentStatus === "fulfilled";
  const partial = fulfillmentStatus === "partially_fulfilled";
  if (deliveryMethod === "pickup") {
    if (partial) return i18n.t("adminOrders.fulfillment.partiallyCollected");
    return i18n.t(
      done
        ? "adminOrders.fulfillment.collected"
        : "adminOrders.fulfillment.readyForCollection",
    );
  }
  if (deliveryMethod === "shipping") {
    if (partial) return i18n.t("adminOrders.fulfillment.partiallyDispatched");
    return i18n.t(
      done
        ? "adminOrders.fulfillment.dispatched"
        : "adminOrders.fulfillment.awaitingDispatch",
    );
  }
  if (partial) return i18n.t("adminOrders.fulfillment.partiallyFulfilled");
  return i18n.t(
    done
      ? "adminOrders.fulfillment.fulfilled"
      : "adminOrders.fulfillment.unfulfilled",
  );
}

/** Primary admin action when marking an outstanding order complete. */
export function fulfillActionLabel(
  deliveryMethod: string | null | undefined,
  i18n: I18n = enI18n,
): string {
  if (deliveryMethod === "pickup")
    return i18n.t("adminOrders.fulfillment.markCollected");
  if (deliveryMethod === "shipping")
    return i18n.t("adminOrders.fulfillment.markDispatched");
  return i18n.t("adminOrders.detail.markFulfilled");
}

/** Inverse action after an order has been marked complete. */
export function unfulfillActionLabel(
  deliveryMethod: string | null | undefined,
  i18n: I18n = enI18n,
): string {
  if (deliveryMethod === "pickup")
    return i18n.t("adminOrders.fulfillment.markNotCollected");
  if (deliveryMethod === "shipping")
    return i18n.t("adminOrders.fulfillment.markNotDispatched");
  return i18n.t("adminOrders.detail.markUnfulfilled");
}

export function deliveryMethodLabel(
  deliveryMethod: string | null | undefined,
  i18n: I18n = enI18n,
): string {
  if (deliveryMethod === "pickup")
    return i18n.t("adminOrders.delivery.collection");
  if (deliveryMethod === "shipping")
    return i18n.t("adminOrders.delivery.postage");
  return i18n.t("adminOrders.delivery.delivery");
}
