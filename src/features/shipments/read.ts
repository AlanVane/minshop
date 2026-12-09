import type { D1Database } from '@cloudflare/workers-types';
import type { Shipment, ShipmentItemLine } from './types.ts';

/**
 * Read-only shipment queries. The customer order page imports ONLY this module;
 * the admin write path lives in db.ts. Keeping the storefront import free of the
 * write module is the code-level expression of the subsystem boundary.
 */

export async function listShipments(
  db: D1Database,
  orderId: number,
): Promise<Shipment[]> {
  const { results } = await db
    .prepare('SELECT * FROM shipments WHERE order_id = ? ORDER BY created_at, id')
    .bind(orderId)
    .all<Shipment>();
  return results ?? [];
}

/** Only the packages a customer may see, oldest first. */
export async function listShippedShipments(
  db: D1Database,
  orderId: number,
): Promise<Shipment[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM shipments
        WHERE order_id = ? AND status = 'shipped'
        ORDER BY COALESCE(shipped_at, created_at), id`,
    )
    .bind(orderId)
    .all<Shipment>();
  return results ?? [];
}

export async function listShipmentItems(
  db: D1Database,
  shipmentId: number,
): Promise<ShipmentItemLine[]> {
  const { results } = await db
    .prepare(
      `SELECT si.shipment_id, si.order_item_id, si.quantity,
              oi.name, oi.quantity AS ordered_quantity,
              oi.product_id, oi.price_cents
         FROM shipment_items si
         JOIN order_items oi ON oi.id = si.order_item_id
        WHERE si.shipment_id = ?
        ORDER BY si.order_item_id`,
    )
    .bind(shipmentId)
    .all<ShipmentItemLine>();
  return results ?? [];
}

export async function listShipmentItemsForOrder(
  db: D1Database,
  orderId: number,
): Promise<ShipmentItemLine[]> {
  const { results } = await db
    .prepare(
      `SELECT si.shipment_id, si.order_item_id, si.quantity,
              oi.name, oi.quantity AS ordered_quantity,
              oi.product_id, oi.price_cents
         FROM shipment_items si
         JOIN shipments s ON s.id = si.shipment_id
         JOIN order_items oi ON oi.id = si.order_item_id
        WHERE s.order_id = ?
        ORDER BY si.shipment_id, si.order_item_id`,
    )
    .bind(orderId)
    .all<ShipmentItemLine>();
  return results ?? [];
}
