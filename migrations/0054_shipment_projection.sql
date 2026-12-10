-- 0054: derive the order projection from shipments and index the read paths.
--
-- `orders.tracking_*` and `orders.fulfillment_status` exist for the list, CSV,
-- legacy readers, and the customer email during the transition. They are
-- written ONLY from shipments. This migration makes the backfilled orders
-- agree with their shipment; the runtime projection (features/shipments/
-- projection.ts) keeps them agreeing afterwards.
--
-- A shipping order whose physical lines are all in shipped shipments is
-- fulfilled; some but not all is partially_fulfilled. Orders with no shipment
-- (pickup, all-digital) keep their existing order-level value.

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
)
WHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id);

-- The earliest shipped shipment is the compatibility face of the order. No
-- reader should treat these columns as complete once an order has more than
-- one package; the admin list and CSV read the shipment summary instead.
UPDATE orders
SET tracking_carrier = (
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
WHERE EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = orders.id);

CREATE INDEX idx_orders_fulfillment_created
  ON orders(fulfillment_status, created_at);
