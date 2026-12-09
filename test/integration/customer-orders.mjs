import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { countOrdersByEmail, listOrdersByEmail } from '../../src/features/orders/db.ts';
import { normalizeOrderEmail } from '../../src/features/orders/email.ts';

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
      'CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, public_id TEXT UNIQUE, email TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)',
    )
    .run();
  await db
    .prepare('CREATE INDEX idx_orders_email_created ON orders(email, created_at DESC)')
    .run();

  // A legacy row as written before normalization, then the 0048 backfill.
  await db
    .prepare('INSERT INTO orders (public_id, email) VALUES (?, ?)')
    .bind('ord_mixed', ' Buyer@Example.com ')
    .run();
  await db
    .prepare(
      'UPDATE orders SET email = lower(trim(email)) WHERE email IS NOT NULL AND email <> lower(trim(email))',
    )
    .run();
  // New writes go through the shared rule.
  await db
    .prepare('INSERT INTO orders (public_id, email) VALUES (?, ?)')
    .bind('ord_new', normalizeOrderEmail(' Other@Example.com '))
    .run();

  const orders = await listOrdersByEmail(db, 'BUYER@EXAMPLE.COM');
  assert.equal(orders.length, 1, 'a case-variant customer email finds the stored order');
  assert.equal(orders[0]?.public_id, 'ord_mixed');
  assert.equal(await countOrdersByEmail(db, ' buyer@example.com '), 1);

  const plan = await db
    .prepare(
      "EXPLAIN QUERY PLAN SELECT * FROM orders WHERE email = 'buyer@example.com' ORDER BY created_at DESC LIMIT 20",
    )
    .all();
  const details = (plan.results ?? []).map((row) => String(row.detail ?? '')).join(' | ');
  assert.match(details, /idx_orders_email_created/, 'the account lookup uses the email index');

  console.log('Customer order email normalization passed: backfill + normalized writes + indexed lookup');
} finally {
  await mf.dispose();
}
