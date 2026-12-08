import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { uniqueSlug } from '../../src/features/products/slug.ts';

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
      'CREATE TABLE products (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1)',
    )
    .run();
  await db
    .prepare(
      'CREATE TABLE product_slug_redirects (old_slug TEXT PRIMARY KEY, product_id INTEGER NOT NULL)',
    )
    .run();
  await db.prepare("INSERT INTO products (id, slug, active) VALUES (1, 'alias-new', 1)").run();
  await db
    .prepare("INSERT INTO product_slug_redirects (old_slug, product_id) VALUES ('alias-old', 1)")
    .run();

  assert.equal(await uniqueSlug(db, 'alias-old'), 'alias-old-2');
  assert.equal(await uniqueSlug(db, 'alias-old', 1), 'alias-old');
  assert.equal(await uniqueSlug(db, 'alias-new'), 'alias-new-2');
  assert.equal(await uniqueSlug(db, 'fresh'), 'fresh');

  console.log('Product slug redirects passed: reserved old slugs are skipped, own old slug is reclaimable');
} finally {
  await mf.dispose();
}
