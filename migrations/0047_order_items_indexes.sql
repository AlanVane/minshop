-- 0047: indexes for order-item reads and per-product sales.
--
-- Order detail, confirmation emails, and download lookups read one order's
-- lines with ORDER BY id; the composite keeps both the filter and the order on
-- the index. The admin product list also sums sold quantities per product,
-- which otherwise scans the whole order_items table once per product.
CREATE INDEX IF NOT EXISTS idx_order_items_order
  ON order_items (order_id, id);

CREATE INDEX IF NOT EXISTS idx_order_items_product
  ON order_items (product_id);
