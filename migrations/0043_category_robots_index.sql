-- Per-category search indexing. 1 = indexable (the existing behavior), 0 =
-- emit noindex on the category page and omit it from sitemap.xml / llms.txt.
-- Additive with a default, so existing rows keep today's behavior.
ALTER TABLE categories ADD COLUMN robots_index INTEGER NOT NULL DEFAULT 1
  CHECK (robots_index IN (0, 1));
