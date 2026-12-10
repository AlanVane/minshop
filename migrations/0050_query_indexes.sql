-- Query indexes for lookups that currently scan a table.
--
-- The admin order page lists exceptions for one order; the existing unresolved
-- index leads with resolved_at, so it cannot serve an order_id lookup.
CREATE INDEX IF NOT EXISTS idx_inventory_exceptions_order
  ON order_inventory_exceptions (order_id);

-- Deleting from the media library checks for references by image_key before
-- removing an R2 object. The gallery's indexes lead with product_id or public_id.
CREATE INDEX IF NOT EXISTS idx_product_images_image_key
  ON product_images (image_key);

-- Expiry sweeps filter by status first. expires_at stays a plain column so the
-- index can narrow on status even though the comparison wraps it in datetime().
CREATE INDEX IF NOT EXISTS idx_pending_payments_status_expires
  ON pending_payments (status, expires_at);
