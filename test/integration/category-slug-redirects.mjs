import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { uniqueCategorySlug } from '../../src/features/categories/slug.ts';

const mf = new Miniflare({
  modules: true,
  script: 'export default { fetch() { return new Response("ok") } }',
  compatibilityDate: '2026-07-20',
  d1Databases: ['DB'],
});

try {
  const db = await mf.getD1Database('DB');
  await db
    .prepare(
      'CREATE TABLE categories (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE)',
    )
    .run();
  await db
    .prepare(
      'CREATE TABLE category_slug_redirects (old_slug TEXT PRIMARY KEY, category_id INTEGER NOT NULL)',
    )
    .run();
  await db.prepare("INSERT INTO categories (id, slug) VALUES (1, 'alias-cat-new')").run();
  await db
    .prepare("INSERT INTO category_slug_redirects (old_slug, category_id) VALUES ('alias-cat-old', 1)")
    .run();

  assert.equal(await uniqueCategorySlug(db, 'alias-cat-old'), 'alias-cat-old-2');
  assert.equal(await uniqueCategorySlug(db, 'alias-cat-old', 1), 'alias-cat-old');
  assert.equal(await uniqueCategorySlug(db, 'alias-cat-new'), 'alias-cat-new-2');
  assert.equal(await uniqueCategorySlug(db, 'fresh'), 'fresh');

  console.log(
    'Category slug redirects passed: reserved old slugs are skipped, own old slug is reclaimable',
  );
} finally {
  await mf.dispose();
}
