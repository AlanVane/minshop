import type { D1Database } from "@cloudflare/workers-types";
import { generatePublicId } from "../ids/publicId.ts";
import { validateAllocation, type AllocationRequest } from "./allocation.ts";
import { orderProjectionStatement } from "./projection.ts";
import { listShipments } from "./read.ts";
import type {
  OrderShipmentSummary,
  RemainingOrderItem,
  Shipment,
} from "./types.ts";

export type {
  OrderShipmentSummary,
  RemainingOrderItem,
  Shipment,
  ShipmentItemLine,
  ShipmentStatus,
} from "./types.ts";
export {
  listShipments,
  listShippedShipments,
  listShipmentItems,
  listShipmentItemsForOrder,
} from "./read.ts";

/**
 * The shipment subsystem's write data access. It owns the package facts; the
 * order row only carries a projection written by `orderProjectionStatement`.
 *
 * Boundary rules:
 * - a shipment belongs to exactly one order and never crosses orders;
 * - a shipment is never hard-deleted once it can own label history;
 * - the admin routes are the only callers. The customer order page imports
 *   read.ts, never this module.
 */

export async function getShipment(
  db: D1Database,
  id: number,
): Promise<Shipment | null> {
  return db
    .prepare("SELECT * FROM shipments WHERE id = ?")
    .bind(id)
    .first<Shipment>();
}

export async function getShipmentByPublicId(
  db: D1Database,
  publicId: string,
): Promise<Shipment | null> {
  return db
    .prepare("SELECT * FROM shipments WHERE public_id = ?")
    .bind(publicId)
    .first<Shipment>();
}

/**
 * The order's only ACTIVE package, or null when it has none or several.
 * Cancelled packages are history; they must not make the order look
 * multi-package or block the compatibility facade from creating a replacement.
 */
export async function getSingleShipmentForOrder(
  db: D1Database,
  orderId: number,
): Promise<Shipment | null> {
  const shipments = (await listShipments(db, orderId)).filter(
    (shipment) => shipment.status !== "cancelled",
  );
  return shipments.length === 1 ? shipments[0]! : null;
}

/** Physical order lines with units still unallocated. */
export async function listRemainingOrderItems(
  db: D1Database,
  orderId: number,
): Promise<RemainingOrderItem[]> {
  const { results } = await db
    .prepare(
      `SELECT oi.id AS order_item_id, oi.name,
              oi.quantity AS ordered_quantity,
              COALESCE(SUM(si.quantity), 0) AS allocated_quantity,
              oi.quantity - COALESCE(SUM(si.quantity), 0) AS remaining_quantity
         FROM order_items oi
         LEFT JOIN (
           SELECT si.order_item_id, si.quantity
             FROM shipment_items si
             JOIN shipments s ON s.id = si.shipment_id
            WHERE s.status != 'cancelled'
         ) si ON si.order_item_id = oi.id
        WHERE oi.order_id = ? AND oi.requires_shipping = 1
        GROUP BY oi.id
       HAVING oi.quantity - COALESCE(SUM(si.quantity), 0) > 0
        ORDER BY oi.id`,
    )
    .bind(orderId)
    .all<RemainingOrderItem>();
  return results ?? [];
}

/**
 * Whether the whole order can be quoted and labelled from the order page.
 *
 * The order-level form declares one package, so it may only be used when the
 * order has at most one ACTIVE package and nothing left on the bench. A
 * cancelled package is history and cannot make the order multi-package.
 */
export type OrderLabelEligibility = "ok" | "partially_packed" | "multi_package";

export async function orderLabelEligibility(
  db: D1Database,
  orderId: number,
): Promise<OrderLabelEligibility> {
  const active = (await listShipments(db, orderId)).filter(
    (shipment) => shipment.status !== "cancelled",
  );
  if (active.length > 1) return "multi_package";
  if (
    active.length === 1 &&
    (await listRemainingOrderItems(db, orderId)).length > 0
  ) {
    return "partially_packed";
  }
  return "ok";
}

/**
 * Create the order's one shipment on demand, for an order that predates the
 * model or was settled during the cutover. Existing packages are never merged:
 * more than one means the caller must use a shipment-specific action.
 *
 * This is the compatibility path, not the packing UI. It takes every physical
 * line, which is exactly what a single-package shop means by "ship the order".
 */
export async function ensureSingleShipment(
  db: D1Database,
  orderId: number,
): Promise<Shipment | null> {
  const existing = await getSingleShipmentForOrder(db, orderId);
  if (existing) return existing;
  const active = (await listShipments(db, orderId)).filter(
    (shipment) => shipment.status !== "cancelled",
  );
  if (active.length > 1) return null;

  const publicId = generatePublicId("shipment");
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO shipments (
           public_id, order_id, status, carrier, tracking_number, label_url, shipped_at
         )
         SELECT ?, o.id,
                CASE
                  WHEN o.fulfillment_status = 'fulfilled'
                    OR o.tracking_number IS NOT NULL
                    OR o.fulfilled_at IS NOT NULL
                  THEN 'shipped' ELSE 'pending'
                END,
                o.tracking_carrier, o.tracking_number, o.label_url, o.fulfilled_at
           FROM orders o
          WHERE o.id = ?
            AND o.status = 'paid'
            AND o.delivery_method = 'shipping'
            AND EXISTS (
              SELECT 1 FROM order_items oi
               WHERE oi.order_id = o.id AND oi.requires_shipping = 1
            )
            AND NOT EXISTS (
              SELECT 1 FROM shipments s
               WHERE s.order_id = o.id AND s.status != 'cancelled'
            )`,
      )
      .bind(publicId, orderId),
    db
      .prepare(
        `INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
         SELECT s.id, oi.id, oi.quantity
           FROM shipments s
           JOIN order_items oi ON oi.order_id = s.order_id
          WHERE s.public_id = ? AND oi.requires_shipping = 1
            AND NOT EXISTS (
              SELECT 1 FROM shipment_items si
               JOIN shipments active ON active.id = si.shipment_id
              WHERE si.order_item_id = oi.id AND active.status != 'cancelled'
            )`,
      )
      .bind(publicId),
  ]);

  if ((results[0]?.meta?.changes ?? 0) > 0) {
    return getShipmentByPublicId(db, publicId);
  }
  // A concurrent caller created it first; use theirs.
  return getSingleShipmentForOrder(db, orderId);
}

/**
 * Pack selected quantities into a new shipment. The batch is one atomic unit:
 * if any line fails the remaining-quantity guard (a concurrent pack won the
 * race), the compensating statements remove the shipment and its partial
 * items. No reader ever sees the half-built package.
 */
export async function createShipment(
  db: D1Database,
  orderId: number,
  requests: readonly AllocationRequest[],
): Promise<Shipment | null> {
  const remaining = await listRemainingOrderItems(db, orderId);
  const checked = validateAllocation(
    remaining.map((line) => ({
      orderItemId: line.order_item_id,
      ordered: line.ordered_quantity,
      allocated: line.allocated_quantity,
    })),
    requests,
  );
  if (!checked.ok) return null;

  const publicId = generatePublicId("shipment");
  const statements = [
    db
      .prepare(
        `INSERT INTO shipments (public_id, order_id, status)
         SELECT ?, ?, 'pending'
          WHERE EXISTS (
            SELECT 1 FROM orders o
             WHERE o.id = ? AND o.status = 'paid'
               AND o.fulfillment_status IN ('unfulfilled', 'partially_fulfilled')
               AND o.delivery_method = 'shipping'
          )
            AND EXISTS (
              SELECT 1 FROM order_items oi
               WHERE oi.order_id = ? AND oi.requires_shipping = 1
            )`,
      )
      .bind(publicId, orderId, orderId, orderId),
    ...requests.map((request) =>
      db
        .prepare(
          `INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
           SELECT s.id, oi.id, ?3
             FROM shipments s
             JOIN order_items oi ON oi.order_id = s.order_id
            WHERE s.public_id = ?1 AND oi.id = ?2 AND oi.requires_shipping = 1
              AND oi.quantity - COALESCE(
                    (SELECT SUM(si.quantity)
                       FROM shipment_items si
                       JOIN shipments active ON active.id = si.shipment_id
                      WHERE si.order_item_id = oi.id
                        AND active.status != 'cancelled'), 0
                  ) >= ?3`,
        )
        .bind(publicId, request.orderItemId, request.quantity),
    ),
    // If any line lost the race, remove the items this batch did write, then
    // the now-empty shipment. Both run in the same D1 transaction.
    db
      .prepare(
        `DELETE FROM shipment_items
          WHERE shipment_id = (SELECT id FROM shipments WHERE public_id = ?1)
            AND (
              SELECT COUNT(*) FROM shipment_items
               WHERE shipment_id = (SELECT id FROM shipments WHERE public_id = ?1)
            ) != ?2`,
      )
      .bind(publicId, requests.length),
    db
      .prepare(
        `DELETE FROM shipments
          WHERE public_id = ?1
            AND NOT EXISTS (
              SELECT 1 FROM shipment_items si WHERE si.shipment_id = shipments.id
            )`,
      )
      .bind(publicId),
  ];

  await db.batch(statements);
  return getShipmentByPublicId(db, publicId);
}

/**
 * Mark one shipment shipped. The guard is per shipment, never per order: a
 * partially fulfilled order must still be able to dispatch its next package,
 * while a purchase already in flight for THIS package keeps the manual path
 * out. The projection and the shipped notification land in the same batch.
 */
export async function shipShipment(
  db: D1Database,
  shipmentId: number,
  orderId: number,
  carrier: string | null,
  trackingNumber: string | null,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipments
            SET status = 'shipped', carrier = ?, tracking_number = ?,
                shipped_at = datetime('now'), updated_at = datetime('now')
          WHERE id = ? AND status = 'pending'
            AND EXISTS (
              SELECT 1 FROM orders o
               WHERE o.id = shipments.order_id
                 AND o.status = 'paid'
                 AND o.delivery_method = 'shipping'
                 AND o.fulfillment_status IN ('unfulfilled', 'partially_fulfilled')
            )
            AND NOT EXISTS (
              SELECT 1 FROM shipping_labels l
               WHERE l.shipment_id = shipments.id
                 AND l.status IN ('purchasing', 'uncertain')
            )`,
      )
      .bind(carrier, trackingNumber, shipmentId),
    // Immediately after the shipment UPDATE so `changes()` below is that
    // transition, not the projection write. A skipped row is revived when the
    // deliverer saw this package as not shippable (unship before it was sent)
    // or email was off at the time; a sent row is revived too, because an
    // unshipped then re-shipped package carries new tracking and the customer
    // must be told again. Dead stays dead (parked deliberately after retries;
    // the admin retry action is the only way out).
    // `changes()` is 0 on a duplicate ship (the UPDATE matched no pending row),
    // so a plain re-submit cannot resurrect a sent row on its own.
    db
      .prepare(
        `INSERT INTO order_notifications (order_id, kind)
         SELECT order_id, 'order-shipped:' || public_id
           FROM shipments
          WHERE id = ? AND status = 'shipped' AND changes() > 0
         ON CONFLICT(order_id, kind) DO UPDATE SET
           state = 'pending', attempts = 0, lease_expires_at = NULL,
           next_attempt_at = NULL, sent_at = NULL, last_error = NULL
         WHERE order_notifications.state IN ('skipped', 'sent')`,
      )
      .bind(shipmentId),
    orderProjectionStatement(db, orderId),
  ]);
  return (results[0]?.meta?.changes ?? 0) > 0;
}

/**
 * Return one package to pending. The label record is deliberately left alone:
 * a purchased label is money, and hiding it here is how it gets lost. The
 * stage 3 UI warns before this is offered on a labelled package.
 */
export async function unshShipment(
  db: D1Database,
  shipmentId: number,
  orderId: number,
): Promise<boolean> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipments
            SET status = 'pending', carrier = NULL, tracking_number = NULL,
                shipped_at = NULL, updated_at = datetime('now')
          WHERE id = ? AND status = 'shipped'`,
      )
      .bind(shipmentId),
    orderProjectionStatement(db, orderId),
  ]);
  return (results[0]?.meta?.changes ?? 0) > 0;
}

export type CancelShipmentResult =
  "cancelled" | "label_attached" | "not_pending";

/**
 * Cancel a PENDING package and release its units back to the unpacked pool.
 * The shipment row and its items stay as history; `listRemainingOrderItems`
 * and the allocation guards exclude cancelled shipments, so the same units can
 * be packed again.
 *
 * A purchased, purchasing, or uncertain label is money. It must be refunded or
 * reconciled first; cancelling would hide the charge and break the audit trail.
 * Quoted or failed attempts carry no money and are discarded with the package.
 */
export async function cancelShipment(
  db: D1Database,
  shipmentId: number,
  orderId: number,
): Promise<CancelShipmentResult> {
  const shipment = await getShipment(db, shipmentId);
  if (
    !shipment ||
    shipment.order_id !== orderId ||
    shipment.status !== "pending"
  ) {
    return "not_pending";
  }

  const label = await db
    .prepare("SELECT status FROM shipping_labels WHERE shipment_id = ?")
    .bind(shipmentId)
    .first<{ status: string }>();
  if (
    label &&
    (label.status === "purchased" ||
      label.status === "purchasing" ||
      label.status === "uncertain")
  ) {
    return "label_attached";
  }

  const results = await db.batch([
    db
      .prepare(
        `UPDATE shipments
            SET status = 'cancelled', updated_at = datetime('now')
          WHERE id = ? AND order_id = ? AND status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM shipping_labels l
               WHERE l.shipment_id = shipments.id
                 AND l.status IN ('purchased', 'purchasing', 'uncertain')
            )`,
      )
      .bind(shipmentId, orderId),
    // Quoted/failed rows have no money behind them. Delete only if the package
    // really became cancelled; a raced update must not strip another state.
    db
      .prepare(
        `DELETE FROM shipping_labels
          WHERE shipment_id = ? AND status IN ('quoted', 'failed')
            AND EXISTS (
              SELECT 1 FROM shipments WHERE id = ? AND status = 'cancelled'
            )`,
      )
      .bind(shipmentId, shipmentId),
    orderProjectionStatement(db, orderId),
  ]);

  return (results[0]?.meta?.changes ?? 0) > 0 ? "cancelled" : "not_pending";
}

export async function orderShipmentSummary(
  db: D1Database,
  orderId: number,
): Promise<OrderShipmentSummary> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM shipments WHERE order_id = ?1) AS shipment_count,
         (
           SELECT COALESCE(SUM(si.quantity), 0)
             FROM shipment_items si
             JOIN shipments s ON s.id = si.shipment_id
            WHERE s.order_id = ?1 AND s.status = 'shipped'
         ) AS shipped_units,
         (
           SELECT COALESCE(SUM(quantity), 0)
             FROM order_items
            WHERE order_id = ?1 AND requires_shipping = 1
         ) AS shippable_units`,
    )
    .bind(orderId)
    .first<OrderShipmentSummary>();
  return row ?? { shipment_count: 0, shipped_units: 0, shippable_units: 0 };
}
