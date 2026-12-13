import type { D1Database } from "@cloudflare/workers-types";
import type { Order } from "../orders/db.ts";

/**
 * Queue and attempt bookkeeping for the Click & Drop poll. The SQL lives here
 * without runtime imports so the Miniflare integration script can exercise it
 * against a real D1; the cron module pulls in the email stack.
 *
 * `click_drop_pushed_at` is fixed at push time, so ordering by it pinned the
 * same oldest 25 parcels at the head of every sweep and starved everything
 * pushed later. `click_drop_synced_at` is the rotation cursor: least recently
 * polled first. `click_drop_sync_attempts` drives `click_drop_next_sync_at`, so
 * a parcel that waits days for its C&D scan backs off instead of consuming a
 * slot every five minutes.
 */

/** Paid, unfulfilled shop orders whose next C&D poll is due. */
export async function listOrdersAwaitingClickDropSync(
  db: D1Database,
  limit = 25,
): Promise<Order[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM orders
        WHERE click_drop_order_id IS NOT NULL
          AND click_drop_sync_dead_at IS NULL
          AND fulfillment_status = 'unfulfilled'
          AND status = 'paid'
          AND (
            click_drop_next_sync_at IS NULL
            OR datetime(click_drop_next_sync_at) <= datetime('now')
          )
        -- NULL sorts first in SQLite, so a freshly pushed order is polled
        -- before the rotation resumes with orders checked earlier.
        ORDER BY click_drop_synced_at ASC, click_drop_pushed_at ASC, id ASC
        LIMIT ?`,
    )
    .bind(limit)
    .all<Order>();
  return results ?? [];
}

/**
 * Record one poll attempt, whatever its outcome. `click_drop_synced_at` moves
 * the order behind everything polled earlier, and the attempt count sets the
 * next eligible time: 5, 10, 20 and 40 minutes, then hourly. Guarded on the
 * dead marker so a manual sync racing the cron cannot resurrect a stopped row.
 *
 * A manual check resets the count instead: a merchant clicking sync while
 * waiting for a scan must not push the automatic poll an hour away.
 */
export async function recordClickDropSyncAttempt(
  db: D1Database,
  orderId: number,
  opts?: { manual?: boolean },
): Promise<void> {
  if (opts?.manual) {
    await db
      .prepare(
        `UPDATE orders
            SET click_drop_synced_at = datetime('now'),
                click_drop_sync_attempts = 0,
                click_drop_next_sync_at = NULL
          WHERE id = ?1 AND click_drop_sync_dead_at IS NULL`,
      )
      .bind(orderId)
      .run();
    return;
  }
  await db
    .prepare(
      `UPDATE orders
          SET click_drop_synced_at = datetime('now'),
              click_drop_sync_attempts = click_drop_sync_attempts + 1,
              click_drop_next_sync_at = CASE
                WHEN click_drop_sync_attempts >= 4 THEN datetime('now', '+60 minutes')
                WHEN click_drop_sync_attempts = 3 THEN datetime('now', '+40 minutes')
                WHEN click_drop_sync_attempts = 2 THEN datetime('now', '+20 minutes')
                WHEN click_drop_sync_attempts = 1 THEN datetime('now', '+10 minutes')
                ELSE datetime('now', '+5 minutes')
              END
        WHERE id = ?1 AND click_drop_sync_dead_at IS NULL`,
    )
    .bind(orderId)
    .run();
}

/**
 * Stop polling a C&D order that no longer exists. Guarded on the column so a
 * second 404 (e.g. the admin button) is a no-op rather than a rewrite.
 */
export async function markClickDropSyncDead(
  db: D1Database,
  orderId: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE orders
          SET click_drop_sync_dead_at = datetime('now')
        WHERE id = ?1 AND click_drop_sync_dead_at IS NULL`,
    )
    .bind(orderId)
    .run();
}

/**
 * Revive an order whose dead marker was set by a 404. A successful remote
 * lookup proves the terminal failure was stale (the API route recovered, or the
 * remote order came back), so polling resumes with a fresh backoff. Guarded on
 * the marker: a healthy order costs one no-op write per poll.
 */
export async function clearClickDropSyncDead(
  db: D1Database,
  orderId: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE orders
          SET click_drop_sync_dead_at = NULL,
              click_drop_sync_attempts = 0,
              click_drop_next_sync_at = NULL
        WHERE id = ?1 AND click_drop_sync_dead_at IS NOT NULL`,
    )
    .bind(orderId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}
