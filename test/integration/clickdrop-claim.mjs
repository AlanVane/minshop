import assert from 'node:assert/strict';
import { createMiniflare } from '../helpers/miniflare.ts';
import {
  claimClickDropPush,
  clearClickDropPushUncertain,
  markClickDropPushUncertain,
  releaseClickDropPushClaim,
  recordClickDropPush,
} from '../../src/features/orders/db.ts';
import {
  CLICK_DROP_PUSH_LEASE_SECONDS,
  isClickDropPushClaimActive,
} from '../../src/features/shipping/clickDrop.ts';

// The Click & Drop push fence against a real D1. C&D does not dedupe by our
// order reference, so the property that matters is atomicity: two tabs that
// both read `click_drop_order_id IS NULL` must not both reach the remote POST.

const mf = createMiniflare();

let failures = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures++;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
};

try {
  const db = await mf.getD1Database('DB');
  await db
    .prepare(
      `CREATE TABLE orders (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         click_drop_order_id INTEGER,
         click_drop_pushed_at TEXT,
         click_drop_push_uncertain_at TEXT
       )`,
    )
    .run();

  let nextId = 0;
  const newOrder = async () => {
    const id = ++nextId;
    await db.prepare('INSERT INTO orders (id) VALUES (?)').bind(id).run();
    return id;
  };
  const row = (id) =>
    db
      .prepare('SELECT click_drop_order_id oid, click_drop_pushed_at pushed FROM orders WHERE id = ?')
      .bind(id)
      .first();

  await check('the first claim wins and the second loses', async () => {
    const id = await newOrder();
    assert.equal(await claimClickDropPush(db, id), true);
    assert.equal(await claimClickDropPush(db, id), false, 'a live lease must fence the second tab');
    const r = await row(id);
    assert.equal(r.oid, null);
    assert.ok(r.pushed, 'the winning claim records its lease timestamp');
    assert.equal(isClickDropPushClaimActive(r.pushed), true);
  });

  await check('release lets a definite failure retry immediately', async () => {
    const id = await newOrder();
    assert.equal(await claimClickDropPush(db, id), true);
    await releaseClickDropPushClaim(db, id);
    assert.equal((await row(id)).pushed, null);
    assert.equal(await claimClickDropPush(db, id), true);
  });

  await check('a claim older than the lease is reclaimable', async () => {
    const id = await newOrder();
    await db
      .prepare("UPDATE orders SET click_drop_pushed_at = datetime('now', ?) WHERE id = ?")
      .bind(`-${CLICK_DROP_PUSH_LEASE_SECONDS + 1} seconds`, id)
      .run();
    const stale = await row(id);
    assert.equal(isClickDropPushClaimActive(stale.pushed), false, 'an expired lease is not active');
    assert.equal(await claimClickDropPush(db, id), true, 'a crashed push must self-heal');
  });

  await check('an uncertain push survives the lease and blocks retries until cleared', async () => {
    const id = await newOrder();
    assert.equal(await claimClickDropPush(db, id), true);
    assert.equal(await markClickDropPushUncertain(db, id), true);
    await db
      .prepare("UPDATE orders SET click_drop_pushed_at = datetime('now', '-1 hour') WHERE id = ?")
      .bind(id)
      .run();
    assert.equal(
      await claimClickDropPush(db, id),
      false,
      'an expired lease must not unlock an uncertain push',
    );
    assert.equal(await clearClickDropPushUncertain(db, id), true);
    assert.equal(await claimClickDropPush(db, id), true, 'clearing allows a retry');
  });

  await check('recording a C&D id clears the uncertain marker', async () => {
    const id = await newOrder();
    assert.equal(await claimClickDropPush(db, id), true);
    assert.equal(await markClickDropPushUncertain(db, id), true);
    assert.equal(await recordClickDropPush(db, id, 5151), true);
    const r = await db
      .prepare(
        'SELECT click_drop_order_id oid, click_drop_push_uncertain_at u FROM orders WHERE id = ?',
      )
      .bind(id)
      .first();
    assert.equal(r.oid, 5151);
    assert.equal(r.u, null);
  });

  await check('recordClickDropPush blocks further claims and survives release', async () => {
    const id = await newOrder();
    assert.equal(await claimClickDropPush(db, id), true);
    assert.equal(await recordClickDropPush(db, id, 4242), true);
    assert.equal(
      await claimClickDropPush(db, id),
      false,
      'a recorded C&D id can never be reclaimed, even after the lease',
    );
    await releaseClickDropPushClaim(db, id);
    const r = await row(id);
    assert.equal(r.oid, 4242, 'release must not clear a claim that recorded an id');
    assert.ok(r.pushed, 'the recorded push timestamp survives release too');
  });
} finally {
  await mf.dispose();
}

if (failures > 0) {
  console.error(`\n${failures} Click & Drop claim check(s) failed`);
  process.exit(1);
}
console.log('\nClick & Drop claim: all checks passed');
