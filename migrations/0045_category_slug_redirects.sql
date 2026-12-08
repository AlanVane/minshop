-- Old category slugs stay reachable and 301 to the current slug. Categories
-- have no active flag, so every rename is recorded; the table is cleaned when
-- the category is deleted.
CREATE TABLE category_slug_redirects (
  old_slug TEXT PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE
);

CREATE TRIGGER categories_reserve_old_slug_insert
BEFORE INSERT ON categories
WHEN EXISTS (SELECT 1 FROM category_slug_redirects WHERE old_slug = NEW.slug)
BEGIN
  SELECT RAISE(ABORT, 'Category slug is reserved by a redirect');
END;

CREATE TRIGGER categories_reserve_old_slug_update
BEFORE UPDATE OF slug ON categories
WHEN OLD.slug <> NEW.slug
  AND EXISTS (
    SELECT 1 FROM category_slug_redirects
    WHERE old_slug = NEW.slug AND category_id <> OLD.id
  )
BEGIN
  SELECT RAISE(ABORT, 'Category slug is reserved by another category');
END;

CREATE TRIGGER categories_keep_old_slug
AFTER UPDATE OF slug ON categories
WHEN OLD.slug <> NEW.slug
BEGIN
  DELETE FROM category_slug_redirects WHERE old_slug = NEW.slug AND category_id = OLD.id;
  INSERT INTO category_slug_redirects (old_slug, category_id) VALUES (OLD.slug, OLD.id);
END;
