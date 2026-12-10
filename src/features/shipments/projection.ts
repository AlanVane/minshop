import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';

/**
 * The ONLY writer of `orders.fulfillment_status` / `orders.tracking_*` on a
 * shipping order. It runs as a sequential statement in the same D1 batch as the
 * shipment write, so readers never see the shipment and the projection disagree.
 *
 * The earliest shipped shipment is written to the order tracking columns as a
 * compatibility face. Once an order has several packages those columns are
 * incomplete by construction; the admin list, CSV, and customer page read the
 * shipment rows, not this projection.
 */
export const ORDER_PROJECTION_SQL = `
UPDATE orders
SET fulfillment_status = (
  SELECT CASE
    -- Nothing physical to ship: a shipped package IS the fulfillment fact.
    -- 0052 backfills one for legacy orders that only had a label row (an
    -- all-digital "Get rates", or an order with no lines left), and those
    -- packages carry no shipment_items, so shipped.units alone reads 0 forever.
    WHEN COALESCE(total.units, 0) = 0 THEN
      CASE
        WHEN EXISTS (
          SELECT 1 FROM shipments s
           WHERE s.order_id = orders.id AND s.status = 'shipped'
        ) THEN 'fulfilled'
        ELSE 'unfulfilled'
      END
    WHEN COALESCE(shipped.units, 0) >= total.units THEN 'fulfilled'
    WHEN COALESCE(shipped.units, 0) > 0 THEN 'partially_fulfilled'
    ELSE 'unfulfilled'
  END
  FROM
    (
      SELECT COALESCE(SUM(oi.quantity), 0) AS units
      FROM order_items oi
      WHERE oi.order_id = orders.id AND oi.requires_shipping = 1
    ) AS total,
    (
      SELECT COALESCE(SUM(si.quantity), 0) AS units
      FROM shipment_items si
      JOIN shipments s ON s.id = si.shipment_id
      WHERE s.order_id = orders.id AND s.status = 'shipped'
    ) AS shipped
),
tracking_carrier = (
  SELECT s.carrier
  FROM shipments s
  WHERE s.order_id = orders.id AND s.status = 'shipped'
  ORDER BY COALESCE(s.shipped_at, s.created_at), s.id
  LIMIT 1
),
tracking_number = (
  SELECT s.tracking_number
  FROM shipments s
  WHERE s.order_id = orders.id AND s.status = 'shipped'
  ORDER BY COALESCE(s.shipped_at, s.created_at), s.id
  LIMIT 1
),
label_url = (
  SELECT s.label_url
  FROM shipments s
  WHERE s.order_id = orders.id AND s.status = 'shipped'
  ORDER BY COALESCE(s.shipped_at, s.created_at), s.id
  LIMIT 1
),
fulfilled_at = (
  SELECT MAX(COALESCE(s.shipped_at, s.updated_at))
  FROM shipments s
  WHERE s.order_id = orders.id AND s.status = 'shipped'
)
WHERE orders.id = ?1
  AND EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id)
`;

/** Bind the projection to one order. Use only after the shipment write in the batch. */
export function orderProjectionStatement(
  db: D1Database,
  orderId: number,
): D1PreparedStatement {
  return db.prepare(ORDER_PROJECTION_SQL).bind(orderId);
}
