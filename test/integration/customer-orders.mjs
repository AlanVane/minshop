import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { countOrdersByEmail, listOrdersByEmail } from '../../src/features/orders/db.ts';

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
    .prepare('INSERT INTO orders (public_id, email) VALUES (?, ?)')
    .bind('ord_mixed', ' Buyer@Example.com ')
    .run();
  await db
    .prepare('INSERT INTO orders (public_id, email) VALUES (?, ?)')
    .bind('ord_lower', 'other@example.com')
    .run();

  const orders = await listOrdersByEmail(db, 'BUYER@EXAMPLE.COM');
  assert.equal(orders.length, 1, 'a case-variant customer email finds the stored order');
  assert.equal(orders[0]?.public_id, 'ord_mixed');
  assert.equal(await countOrdersByEmail(db, ' buyer@example.com '), 1);

  console.log('Customer order email normalization passed: mixed-case lookup + count');
} finally {
  await mf.dispose();
}
