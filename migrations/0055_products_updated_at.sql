-- 0055: product edit optimistic concurrency.
-- The admin edit form carries the row's updated_at; the update only lands when
-- it still matches. Backfill existing rows from created_at so every product has
-- a version to compare against.
ALTER TABLE products ADD COLUMN updated_at TEXT;
UPDATE products SET updated_at = created_at WHERE updated_at IS NULL;
