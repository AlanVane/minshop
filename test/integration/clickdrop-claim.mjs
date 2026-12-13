import assert from 'node:assert/strict';
import { createMiniflare } from '../helpers/miniflare.ts';
import {
  claimClickDropPush,
  clearClickDropPushUncertain,
  forgetDeadClickDropOrder,
  markClickDropPushUncertain,
  releaseClickDropPushClaim,
  recordClickDropPush,
} from '../../src/features/orders/db.ts';
import {
  clearClickDropSyncDead,
  listOrdersAwaitingClickDropSync,
  recordClickDropSyncAttempt,
} from '../../src/features/shipping/clickDropSyncStore.ts';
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
         status TEXT NOT NULL DEFAULT 'paid',
         fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled',
         click_drop_order_id INTEGER,
         click_drop_pushed_at TEXT,
         click_drop_push_uncertain_at TEXT,
         click_drop_sync_dead_at TEXT,
         click_drop_synced_at TEXT,
         click_drop_sync_attempts INTEGER NOT NULL DEFAULT 0,
         click_drop_next_sync_at TEXT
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

  await check('a dead remote order can be forgotten so it can be pushed again', async () => {
    const id = await newOrder();
    await db
      .prepare(
        `UPDATE orders
            SET click_drop_order_id = 777,
                click_drop_pushed_at = datetime('now'),
                click_drop_sync_dead_at = datetime('now'),
                click_drop_synced_at = datetime('now'),
                click_drop_sync_attempts = 3,
                click_drop_next_sync_at = datetime('now', '+1 hour')
          WHERE id = ?`,
      )
      .bind(id)
      .run();
    assert.equal(await forgetDeadClickDropOrder(db, id), true);
    const r = await db
      .prepare(
        `SELECT click_drop_order_id oid, click_drop_pushed_at pushed,
                click_drop_sync_dead_at dead, click_drop_synced_at synced,
                click_drop_sync_attempts n, click_drop_next_sync_at next
           FROM orders WHERE id = ?`,
      )
      .bind(id)
      .first();
    assert.equal(r.oid, null, 'the dead remote pointer is cleared');
    assert.equal(r.pushed, null);
    assert.equal(r.dead, null);
    assert.equal(r.synced, null);
    assert.equal(r.n, 0);
    assert.equal(r.next, null);
    assert.equal(
      await forgetDeadClickDropOrder(db, id),
      false,
      'only a dead order can be forgotten',
    );
  });

  await check('a live remote order is never forgotten', async () => {
    const id = await newOrder();
    await db.prepare('UPDATE orders SET click_drop_order_id = 808 WHERE id = ?').bind(id).run();
    assert.equal(await forgetDeadClickDropOrder(db, id), false, 'no dead marker');
    assert.equal((await row(id)).oid, 808);
  });

  await check('a recovered poll clears the dead marker and rejoins the queue', async () => {
    const id = await newOrder();
    await db
      .prepare(
        `UPDATE orders
            SET click_drop_order_id = 909,
                click_drop_sync_dead_at = datetime('now'),
                click_drop_sync_attempts = 4,
                click_drop_next_sync_at = datetime('now', '+1 hour')
          WHERE id = ?`,
      )
      .bind(id)
      .run();
    let queued = await listOrdersAwaitingClickDropSync(db, 25);
    assert.ok(
      !queued.some((order) => order.id === id),
      'a dead order is not polled',
    );
    assert.equal(await clearClickDropSyncDead(db, id), true);
    queued = await listOrdersAwaitingClickDropSync(db, 25);
    assert.ok(
      queued.some((order) => order.id === id),
      'a revived order rejoins the poll queue',
    );
    assert.equal(await clearClickDropSyncDead(db, id), false, 'a healthy order is left alone');
  });

  await check('the sync queue rotates by last poll and backs off pending orders', async () => {
    await db.prepare("UPDATE orders SET fulfillment_status = 'fulfilled'").run();
    const a = await newOrder();
    const b = await newOrder();
    const c = await newOrder();
    const seed = (id, pushedMinutes) =>
      db
        .prepare(
          `UPDATE orders
              SET click_drop_order_id = ?, click_drop_pushed_at = datetime('now', ?)
            WHERE id = ?`,
        )
        .bind(1000 + id, `-${pushedMinutes} minutes`, id)
        .run();
    await seed(a, 30);
    await seed(b, 20);
    await seed(c, 1);
    // b was polled a minute ago; a and c have never been polled.
    await db
      .prepare("UPDATE orders SET click_drop_synced_at = datetime('now', '-1 minute') WHERE id = ?")
      .bind(b)
      .run();

    let queued = await listOrdersAwaitingClickDropSync(db, 2);
    assert.deepEqual(
      queued.map((order) => order.id),
      [a, c],
      'never-polled orders come first, oldest push first',
    );

    await recordClickDropSyncAttempt(db, a);
    const attempt = await db
      .prepare(
        'SELECT click_drop_sync_attempts n, click_drop_synced_at seen, click_drop_next_sync_at next FROM orders WHERE id = ?',
      )
      .bind(a)
      .first();
    assert.equal(attempt.n, 1);
    assert.ok(attempt.seen, 'the attempt records when the order was polled');
    assert.ok(attempt.next, 'the attempt sets a backoff window');

    queued = await listOrdersAwaitingClickDropSync(db, 25);
    assert.ok(
      !queued.some((order) => order.id === a),
      'a backed-off order is not polled again immediately',
    );

    // A manual check resets the backoff, so a merchant clicking sync cannot
    // push the automatic poll an hour away.
    await recordClickDropSyncAttempt(db, a, { manual: true });
    const reset = await db
      .prepare('SELECT click_drop_sync_attempts n, click_drop_next_sync_at next FROM orders WHERE id = ?')
      .bind(a)
      .first();
    assert.equal(reset.n, 0);
    assert.equal(reset.next, null);
    queued = await listOrdersAwaitingClickDropSync(db, 25);
    assert.equal(queued.at(-1).id, a, 'a manually checked order rejoins the rotation, not the head');
  });
} finally {
  await mf.dispose();
}

if (failures > 0) {
  console.error(`\n${failures} Click & Drop claim check(s) failed`);
  process.exit(1);
}
console.log('\nClick & Drop claim: all checks passed');
