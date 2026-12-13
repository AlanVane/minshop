-- 0060: rotate Click & Drop polling and back off long-pending parcels.
--
-- The sweep selected `ORDER BY click_drop_pushed_at LIMIT 25`, and push time
-- never changes. A parcel that stayed pending in C&D held its slot forever, so
-- later pushes were never polled. `click_drop_synced_at` is the rotation
-- cursor: the least recently polled orders are checked first. The attempt
-- count grows `click_drop_next_sync_at`, so a parcel waiting days for its scan
-- is not fetched every five minutes. Additive; NULL means never polled and
-- immediately eligible.

ALTER TABLE orders ADD COLUMN click_drop_synced_at TEXT;
ALTER TABLE orders ADD COLUMN click_drop_sync_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN click_drop_next_sync_at TEXT;
