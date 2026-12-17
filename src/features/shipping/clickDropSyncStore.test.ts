import { describe, expect, it } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  clearClickDropSyncDead,
  listOrdersAwaitingClickDropSync,
  markClickDropSyncDead,
  recordClickDropSyncAttempt,
} from "./clickDropSyncStore";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, public_id, amount_total_cents, status, fulfillment_status, click_drop_order_id, click_drop_pushed_at, click_drop_synced_at, click_drop_sync_attempts, click_drop_next_sync_at, click_drop_sync_dead_at)
        VALUES
          (1, 'ord_aaaaaaaaaa', 1000, 'paid', 'unfulfilled', 10, '2026-01-01 10:00:00', NULL, 0, NULL, NULL),
          (2, 'ord_bbbbbbbbbb', 1000, 'paid', 'unfulfilled', 20, '2026-01-02 10:00:00', '2026-01-03 10:00:00', 1, NULL, NULL),
          (3, 'ord_cccccccccc', 1000, 'paid', 'unfulfilled', 30, '2026-01-03 10:00:00', NULL, 0, datetime('now', '+1 hour'), NULL),
          (4, 'ord_dddddddddd', 1000, 'paid', 'unfulfilled', 40, '2026-01-04 10:00:00', NULL, 0, NULL, datetime('now')),
          (5, 'ord_eeeeeeeeee', 1000, 'paid', 'fulfilled', 50, '2026-01-05 10:00:00', NULL, 0, NULL, NULL),
          (6, 'ord_ffffffffff', 1000, 'pending', 'unfulfilled', 60, '2026-01-06 10:00:00', NULL, 0, NULL, NULL),
          (7, 'ord_gggggggggg', 1000, 'paid', 'unfulfilled', NULL, NULL, NULL, 0, NULL, NULL);
    `,
  });
}

const fields = async (fake: ReturnType<typeof createFakeD1>, id: number) =>
  fake.db
    .prepare(
      "SELECT click_drop_synced_at, click_drop_sync_attempts, click_drop_next_sync_at, click_drop_sync_dead_at FROM orders WHERE id = ?",
    )
    .bind(id)
    .first<{
      click_drop_synced_at: string | null;
      click_drop_sync_attempts: number;
      click_drop_next_sync_at: string | null;
      click_drop_sync_dead_at: string | null;
    }>();

describe("clickDropSyncStore", () => {
  it("lists only due, live, paid, unfulfilled orders with a C&D id in rotation order", async () => {
    const fake = seeded();
    const rows = await listOrdersAwaitingClickDropSync(fake.db);
    // Order 1 has NULL synced_at and sorts first; order 2 was polled earlier; order 3 is backed off.
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
    expect(
      (await listOrdersAwaitingClickDropSync(fake.db, 1)).map((r) => r.id),
    ).toEqual([1]);
    fake.close();
  });

  it("recordClickDropSyncAttempt increments attempts and applies escalating backoff", async () => {
    const fake = seeded();
    const scheduled = async (id: number) => {
      await recordClickDropSyncAttempt(fake.db, id);
      return fields(fake, id);
    };

    const first = await scheduled(1);
    expect(first?.click_drop_sync_attempts).toBe(1);
    expect(first?.click_drop_synced_at).toBeTruthy();
    expect(first?.click_drop_next_sync_at).toBeTruthy();

    // Each subsequent count raises the backoff window (5/10/20/40/60 min).
    const windows: Array<{ attempts: number; minutes: number }> = [];
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_sync_attempts = 0, click_drop_next_sync_at = NULL WHERE id = 1",
      )
      .run();
    for (const expected of [5, 10, 20, 40, 60]) {
      await fake.db
        .prepare(
          "UPDATE orders SET click_drop_next_sync_at = NULL WHERE id = 1",
        )
        .run();
      const before = (await fields(fake, 1))!.click_drop_sync_attempts;
      await recordClickDropSyncAttempt(fake.db, 1);
      const after = await fields(fake, 1);
      expect(after?.click_drop_sync_attempts).toBe(before + 1);
      // Compare scheduled time to now in SQLite.
      const diff = await fake.db
        .prepare("SELECT (julianday(?) - julianday('now')) * 24 * 60 AS m")
        .bind(after?.click_drop_next_sync_at)
        .first<{ m: number }>();
      windows.push({
        attempts: before + 1,
        minutes: Math.round(diff?.m ?? -1),
      });
      expect(Math.abs(Math.round(diff?.m ?? 0) - expected)).toBeLessThanOrEqual(
        1,
      );
    }
    expect(windows.map((w) => w.minutes)).toEqual([5, 10, 20, 40, 60]);
    fake.close();
  });

  it("manual sync resets attempts and clears backoff", async () => {
    const fake = seeded();
    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_sync_attempts = 4, click_drop_next_sync_at = datetime('now', '+1 hour') WHERE id = 1",
      )
      .run();
    await recordClickDropSyncAttempt(fake.db, 1, { manual: true });
    const row = await fields(fake, 1);
    expect(row).toMatchObject({
      click_drop_sync_attempts: 0,
      click_drop_next_sync_at: null,
    });
    expect(row?.click_drop_synced_at).toBeTruthy();
    fake.close();
  });

  it("attempt and manual writes do not touch orders marked dead", async () => {
    const fake = seeded();
    await recordClickDropSyncAttempt(fake.db, 4);
    await recordClickDropSyncAttempt(fake.db, 4, { manual: true });
    expect(await fields(fake, 4)).toMatchObject({
      click_drop_sync_attempts: 0,
      click_drop_next_sync_at: null,
      click_drop_synced_at: null,
    });
    fake.close();
  });

  it("returns an empty list when D1 omits results", async () => {
    const stmt = {
      bind() {
        return stmt;
      },
      async all() {
        return {};
      },
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await listOrdersAwaitingClickDropSync(db)).toEqual([]);
  });

  it("markClickDropSyncDead is guarded/idempotent and clearClickDropSyncDead revives with fresh backoff", async () => {
    const fake = seeded();
    await markClickDropSyncDead(fake.db, 1);
    const dead = await fields(fake, 1);
    expect(dead?.click_drop_sync_dead_at).toBeTruthy();
    // Already dead: second mark is a no-op (timestamp preserved).
    await markClickDropSyncDead(fake.db, 1);
    expect((await fields(fake, 1))?.click_drop_sync_dead_at).toBe(
      dead?.click_drop_sync_dead_at,
    );

    await fake.db
      .prepare(
        "UPDATE orders SET click_drop_sync_attempts = 3, click_drop_next_sync_at = datetime('now', '+1 hour') WHERE id = 1",
      )
      .run();
    await expect(clearClickDropSyncDead(fake.db, 1)).resolves.toBe(true);
    expect(await fields(fake, 1)).toMatchObject({
      click_drop_sync_dead_at: null,
      click_drop_sync_attempts: 0,
      click_drop_next_sync_at: null,
    });
    // Healthy row (not dead) is a no-op false.
    await expect(clearClickDropSyncDead(fake.db, 2)).resolves.toBe(false);
    await expect(clearClickDropSyncDead(fake.db, 999)).resolves.toBe(false);
    fake.close();
  });
});
