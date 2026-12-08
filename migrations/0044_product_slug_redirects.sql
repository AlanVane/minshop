-- Old product slugs stay reachable and 301 to the current slug. The triggers
-- record a rename, reserve a recorded slug against a different product, and
-- keep the table in sync when a product reclaims one of its own old slugs.
CREATE TABLE product_slug_redirects (
  old_slug TEXT PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE
);

CREATE TRIGGER products_reserve_old_slug_insert
BEFORE INSERT ON products
WHEN EXISTS (SELECT 1 FROM product_slug_redirects WHERE old_slug = NEW.slug)
BEGIN
  SELECT RAISE(ABORT, 'Product slug is reserved by a redirect');
END;

CREATE TRIGGER products_reserve_old_slug_update
BEFORE UPDATE OF slug ON products
WHEN OLD.slug <> NEW.slug
  AND EXISTS (
    SELECT 1 FROM product_slug_redirects
    WHERE old_slug = NEW.slug AND product_id <> OLD.id
  )
BEGIN
  SELECT RAISE(ABORT, 'Product slug is reserved by another product');
END;

CREATE TRIGGER products_keep_old_slug
AFTER UPDATE OF slug ON products
WHEN OLD.slug <> NEW.slug
BEGIN
  DELETE FROM product_slug_redirects WHERE old_slug = NEW.slug AND product_id = OLD.id;
  INSERT INTO product_slug_redirects (old_slug, product_id)
    SELECT OLD.slug, OLD.id WHERE OLD.active = 1;
END;
