import assert from 'node:assert/strict';
import { createMiniflare } from '../helpers/miniflare.ts';
import { updateProduct } from '../../src/features/products/db.ts';

const mf = createMiniflare();

try {
  const db = await mf.getD1Database('DB');
  await db
    .prepare(
      `CREATE TABLE products (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         name TEXT NOT NULL,
         slug TEXT NOT NULL UNIQUE,
         description TEXT,
         price_cents INTEGER NOT NULL,
         currency TEXT NOT NULL,
         image_key TEXT,
         stock INTEGER NOT NULL,
         active INTEGER NOT NULL,
         weight_grams INTEGER,
         requires_shipping INTEGER NOT NULL,
         hs_code TEXT,
         country_of_origin TEXT,
         customs_description TEXT,
         members_only INTEGER NOT NULL DEFAULT 0,
         updated_at TEXT
       )`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO products
         (name, slug, description, price_cents, currency, image_key, stock, active,
          weight_grams, requires_shipping, hs_code, country_of_origin, customs_description, members_only)
       VALUES ('Original', 'original', NULL, 100, 'usd', 'img_1', 5, 1, 500, 1, '1234', 'US', NULL, 1)`,
    )
    .run();

  await updateProduct(db, 1, { stock: 7 });
  let row = await db.prepare('SELECT * FROM products WHERE id = 1').first();
  assert.equal(row.stock, 7, 'the edited field is written');
  assert.equal(row.name, 'Original', 'an omitted name is preserved');
  assert.equal(row.members_only, 1, 'an omitted members_only is preserved');
  assert.equal(row.hs_code, '1234', 'an omitted customs field is preserved');
  assert.equal(row.weight_grams, 500, 'an omitted weight is preserved');

  await updateProduct(db, 1, { name: 'Renamed', members_only: 0 });
  row = await db.prepare('SELECT * FROM products WHERE id = 1').first();
  assert.equal(row.name, 'Renamed');
  assert.equal(row.members_only, 0);
  assert.equal(row.stock, 7, 'the previous stock edit is preserved');

  await updateProduct(db, 1, {});
  row = await db.prepare('SELECT * FROM products WHERE id = 1').first();
  assert.equal(row.name, 'Renamed');
  assert.equal(row.stock, 7);

  // Optimistic concurrency: a stale version is rejected without writing, and the
  // current version still writes.
  const version = (
    await db.prepare('SELECT updated_at FROM products WHERE id = 1').first()
  ).updated_at;
  assert.equal(
    await updateProduct(db, 1, { stock: 99 }, 'stale-version'),
    false,
    'a stale version is rejected',
  );
  row = await db.prepare('SELECT * FROM products WHERE id = 1').first();
  assert.equal(row.stock, 7, 'the rejected update wrote nothing');
  assert.equal(
    await updateProduct(db, 1, { stock: 8 }, version),
    true,
    'the current version writes',
  );
  row = await db.prepare('SELECT * FROM products WHERE id = 1').first();
  assert.equal(row.stock, 8);

  console.log('Product partial update passed: omitted fields preserved, explicit fields written');
} finally {
  await mf.dispose();
}
