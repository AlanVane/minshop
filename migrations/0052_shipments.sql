-- 0052: shipments and shipment items. Additive.
--
-- A shipment is one physical package. `orders.tracking_*` stays as a
-- compatibility projection, but the shipment is the authoritative record from
-- here on. Backfill gives every existing shipping order one shipment; pickup
-- and digital orders keep the order-level path.
--
-- `order_items.requires_shipping` is snapshotted now because the old order row
-- did not carry it. It decides which lines can be packed into a shipment and
-- which lines count towards "partially fulfilled". The settlement writer starts
-- filling it in the multi-package phase; existing rows use the product's
-- current flag, and a deleted product falls back to the file entitlement.

ALTER TABLE order_items ADD COLUMN requires_shipping INTEGER NOT NULL DEFAULT 1;

UPDATE order_items
SET requires_shipping = COALESCE(
  (SELECT p.requires_shipping FROM products p WHERE p.id = order_items.product_id),
  CASE WHEN order_items.file_key IS NOT NULL THEN 0 ELSE 1 END
);

CREATE TABLE shipments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'shipped', 'cancelled')
  ),
  carrier TEXT,
  tracking_number TEXT,
  label_url TEXT,
  shipped_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_shipments_order ON shipments(order_id, created_at, id);
CREATE INDEX idx_shipments_order_status ON shipments(order_id, status);

CREATE TABLE shipment_items (
  shipment_id INTEGER NOT NULL REFERENCES shipments(id),
  order_item_id INTEGER NOT NULL REFERENCES order_items(id),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (shipment_id, order_item_id)
);

CREATE INDEX idx_shipment_items_order_item ON shipment_items(order_item_id);

-- One shipment per existing order that has something physical to ship, or any
-- fulfillment fact worth preserving. The label/attempt clauses run even when
-- the order has no shippable line: a paid label is money, and the shipment is
-- the only thing that can own its state after 0053.
--
-- Retry-safe backfill: if a previous attempt created the tables but stopped
-- before the inserts, the guards below prevent a second package for an order
-- that already has one. The DDL itself is one-shot: a run that starts from the
-- top fails at ALTER/CREATE, so inspect D1 instead of rerunning blindly.
INSERT INTO shipments (
  public_id, order_id, status, carrier, tracking_number, label_url, shipped_at,
  created_at, updated_at
)
SELECT
  'shp_' || lower(substr(hex(randomblob(10)), 1, 10)),
  o.id,
  -- Dispatch follows the ORDER's intent, not just the money. The old
  -- unfulfill path cleared tracking/fulfilled_at but left label_url and the
  -- purchased label row behind; treating either as dispatch would silently
  -- undo the merchant's "needs work" decision. A label-only order stays
  -- pending and surfaces the paid label for reconciliation.
  CASE
    WHEN o.fulfillment_status = 'fulfilled'
      OR o.tracking_number IS NOT NULL
      OR o.fulfilled_at IS NOT NULL
    THEN 'shipped'
    ELSE 'pending'
  END,
  o.tracking_carrier,
  o.tracking_number,
  o.label_url,
  o.fulfilled_at,
  o.created_at,
  o.created_at
FROM orders o
WHERE (
    (
      EXISTS (
        SELECT 1 FROM order_items oi
         WHERE oi.order_id = o.id AND oi.requires_shipping = 1
      )
      AND (
        o.delivery_method = 'shipping'
        OR o.delivery_method IS NULL
        OR o.tracking_number IS NOT NULL
        OR o.label_url IS NOT NULL
        OR o.fulfilled_at IS NOT NULL
        OR EXISTS (SELECT 1 FROM shipping_labels l WHERE l.order_id = o.id)
        OR EXISTS (SELECT 1 FROM shipping_label_attempts a WHERE a.order_id = o.id)
      )
    )
    OR EXISTS (SELECT 1 FROM shipping_labels l WHERE l.order_id = o.id)
    OR EXISTS (SELECT 1 FROM shipping_label_attempts a WHERE a.order_id = o.id)
  )
  AND NOT EXISTS (SELECT 1 FROM shipments existing WHERE existing.order_id = o.id);

-- Every backfilled shipment owns all of the order's physical lines. A later
-- re-pack can split quantities, but the migration must not leave a legacy
-- shipment unable to answer "what is in this box?". A re-run skips lines that
-- are already allocated, so the primary key never trips a duplicate.
INSERT INTO shipment_items (shipment_id, order_item_id, quantity)
SELECT s.id, oi.id, oi.quantity
FROM shipments s
JOIN order_items oi ON oi.order_id = s.order_id
WHERE oi.requires_shipping = 1
  AND NOT EXISTS (
    SELECT 1 FROM shipment_items si
     WHERE si.shipment_id = s.id AND si.order_item_id = oi.id
  );
