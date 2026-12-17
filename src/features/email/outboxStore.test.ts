import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  claimNotification,
  guestLinkReissueKind,
  isGuestLinkReissueKind,
  isNotificationKind,
  listFailedNotifications,
  listStaleNotificationOrders,
  listUndeliveredKinds,
  markNotificationFailed,
  markNotificationSent,
  markNotificationSkipped,
  MAX_ATTEMPTS,
  queueNotification,
  requeueDeadNotification,
  reissueGeneration,
} from "./outboxStore";

function seeded() {
  return createFakeD1({
    seed: `
      INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_aaaaaaaaaa', 1000);
      INSERT INTO order_notifications (order_id, kind, state, attempts, last_error, created_at, sent_at, lease_expires_at, next_attempt_at)
        VALUES
          (1, 'customer-receipt', 'pending', 0, NULL, '2026-01-01 10:00:00', NULL, NULL, NULL),
          (1, 'owner-notification', 'processing', 1, NULL, '2026-01-02 10:00:00', NULL, datetime('now', '-10 minutes'), NULL),
          (1, 'order-shipped', 'processing', 1, NULL, '2026-01-03 10:00:00', NULL, datetime('now', '+10 minutes'), NULL),
          (1, 'guest-link-reissue:4', 'dead', 5, 'smtp down', '2026-01-04 10:00:00', NULL, NULL, NULL),
          (1, 'guest-link-reissue:5', 'skipped', 0, NULL, '2026-01-05 10:00:00', NULL, NULL, NULL),
          (1, 'guest-link-reissue:6', 'sent', 1, NULL, '2026-01-06 10:00:00', '2026-01-06 11:00:00', NULL, NULL);
    `,
  });
}

describe("notification kind helpers", () => {
  it("builds and parses shipment and guest-link reissue kinds", () => {
    expect(isNotificationKind("customer-receipt")).toBe(true);
    expect(isNotificationKind("guest-link-reissue:2")).toBe(true);
    expect(isNotificationKind("order-shipped:shp_aaaaaaaaaa")).toBe(true);
    expect(isNotificationKind("bogus")).toBe(false);

    expect(guestLinkReissueKind(3)).toBe("guest-link-reissue:3");
    expect(isGuestLinkReissueKind("guest-link-reissue:3")).toBe(true);
    expect(isGuestLinkReissueKind("guest-link-reissue:0")).toBe(false);
    expect(isGuestLinkReissueKind("guest-link-reissue:x")).toBe(false);
    expect(reissueGeneration("guest-link-reissue:12")).toBe(12);
    expect(reissueGeneration("order-shipped")).toBeNull();
    expect(reissueGeneration("guest-link-reissue:-1")).toBeNull();
  });
});

describe("queueNotification and reads", () => {
  it("queueNotification inserts once and ignores duplicate (order, kind)", async () => {
    const fake = seeded();
    await queueNotification(fake.db, 1, "customer-receipt");
    await queueNotification(fake.db, 1, "guest-link-reissue:2");
    expect(
      await fake.db
        .prepare(
          "SELECT COUNT(*) AS n FROM order_notifications WHERE order_id = 1",
        )
        .first<{ n: number }>(),
    ).toEqual({ n: 7 });
    // Existing row state is preserved by INSERT OR IGNORE.
    expect(
      await fake.db
        .prepare(
          "SELECT state FROM order_notifications WHERE kind = 'customer-receipt'",
        )
        .first(),
    ).toEqual({ state: "pending" });
    fake.close();
  });

  it("listUndeliveredKinds returns pending and expired-lease processing rows", async () => {
    const fake = seeded();
    expect(await listUndeliveredKinds(fake.db, 1)).toEqual([
      "customer-receipt",
      "owner-notification",
    ]);
    expect(await listUndeliveredKinds(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("listFailedNotifications returns dead and skipped rows newest first", async () => {
    const fake = seeded();
    expect(await listFailedNotifications(fake.db, 1)).toEqual([
      {
        kind: "guest-link-reissue:5",
        state: "skipped",
        attempts: 0,
        last_error: null,
        created_at: "2026-01-05 10:00:00",
      },
      {
        kind: "guest-link-reissue:4",
        state: "dead",
        attempts: 5,
        last_error: "smtp down",
        created_at: "2026-01-04 10:00:00",
      },
    ]);
    expect(await listFailedNotifications(fake.db, 999)).toEqual([]);
    fake.close();
  });

  it("requeueDeadNotification revives only dead rows and resets retry state", async () => {
    const fake = seeded();
    await expect(requeueDeadNotification(fake.db, 1, "guest-link-reissue:4")).resolves.toBe(
      true,
    );
    const row = await fake.db
      .prepare(
        "SELECT state, attempts, lease_expires_at, next_attempt_at, sent_at, last_error FROM order_notifications WHERE kind = 'guest-link-reissue:4'",
      )
      .first<Record<string, unknown>>();
    expect(row).toEqual({
      state: "pending",
      attempts: 0,
      lease_expires_at: null,
      next_attempt_at: null,
      sent_at: null,
      last_error: null,
    });
    await expect(requeueDeadNotification(fake.db, 1, "guest-link-reissue:4")).resolves.toBe(
      false,
    );
    await expect(
      requeueDeadNotification(fake.db, 1, "guest-link-reissue:5"),
    ).resolves.toBe(false);
    await expect(requeueDeadNotification(fake.db, 1, "guest-link-reissue:6")).resolves.toBe(
      false,
    );
    await expect(requeueDeadNotification(fake.db, 1, "guest-link-reissue:99")).resolves.toBe(
      false,
    );
    fake.close();
  });

  it("listStaleNotificationOrders applies age, backoff, and lease filters", async () => {
    const fake = createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_aaaaaaaaaa', 1000), (2, 'ord_bbbbbbbbbb', 1000), (3, 'ord_cccccccccc', 1000);
        INSERT INTO order_notifications (order_id, kind, state, created_at, lease_expires_at, next_attempt_at)
          VALUES
            (1, 'a', 'pending', datetime('now', '-1 hour'), NULL, NULL),
            (2, 'a', 'pending', datetime('now', '-1 hour'), NULL, datetime('now', '+1 hour')),
            (2, 'b', 'processing', '2026-01-01 00:00:00', datetime('now', '-10 minutes'), NULL),
            (3, 'a', 'pending', datetime('now', '-5 seconds'), NULL, NULL),
            (3, 'b', 'processing', '2026-01-01 00:00:00', datetime('now', '+10 minutes'), NULL);
      `,
    });
    expect(await listStaleNotificationOrders(fake.db, 10, 60)).toEqual([2, 1]);
    expect(await listStaleNotificationOrders(fake.db, 1, 60)).toEqual([2]);
    fake.close();
  });
});

describe("claim and completion fencing", () => {
  function claimDb() {
    return createFakeD1({
      seed: `
        INSERT INTO orders (id, public_id, amount_total_cents) VALUES (1, 'ord_aaaaaaaaaa', 1000);
        INSERT INTO order_notifications (order_id, kind, state, attempts, created_at)
          VALUES (1, 'customer-receipt', 'pending', 0, datetime('now', '-1 hour'));
      `,
    });
  }
  const row = async (
    fake: ReturnType<typeof createFakeD1>,
    kind = "customer-receipt",
  ) =>
    fake.db
      .prepare(
        "SELECT state, attempts, lease_expires_at, sent_at, last_error, next_attempt_at FROM order_notifications WHERE order_id = 1 AND kind = ?",
      )
      .bind(kind)
      .first<Record<string, unknown>>();

  it("claimNotification claims once, increments attempts, and sets a lease", async () => {
    const fake = claimDb();
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBe(1);
    const claimed = await row(fake);
    expect(claimed).toMatchObject({ state: "processing", attempts: 1 });
    expect(claimed?.lease_expires_at).toBeTruthy();
    // A concurrent claim sees a live lease and loses.
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBeNull();
    expect(await claimNotification(fake.db, 1, "guest-link-reissue:99")).toBeNull();
    fake.close();
  });

  it("claimNotification reclaims an expired lease and parks maxed-out attempts as dead", async () => {
    const fake = claimDb();
    await claimNotification(fake.db, 1, "customer-receipt");
    await fake.db
      .prepare(
        "UPDATE order_notifications SET lease_expires_at = datetime('now', '-1 minute') WHERE order_id = 1 AND kind = 'customer-receipt'",
      )
      .run();
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBe(2);

    // Simulate attempts exhausted with an expired lease → marked dead, not reclaimed.
    await fake.db
      .prepare(
        "UPDATE order_notifications SET attempts = ?, lease_expires_at = datetime('now', '-1 minute') WHERE order_id = 1 AND kind = 'customer-receipt'",
      )
      .bind(MAX_ATTEMPTS)
      .run();
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBeNull();
    const parked = await row(fake);
    expect(parked?.state).toBe("dead");
    expect(parked?.last_error).toBe(
      "delivery repeatedly interrupted (lease expired)",
    );

    // Existing error text is preserved when parking.
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'processing', attempts = ?, lease_expires_at = datetime('now', '-1 minute'), last_error = 'previous' WHERE order_id = 1 AND kind = 'customer-receipt'",
      )
      .bind(MAX_ATTEMPTS)
      .run();
    await claimNotification(fake.db, 1, "customer-receipt");
    expect((await row(fake))?.last_error).toBe("previous");
    fake.close();
  });

  it("sent/skipped/failed completions require the matching claim attempt", async () => {
    const fake = claimDb();
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBe(1);

    // Wrong fencing token is ignored.
    await markNotificationSent(fake.db, 1, "customer-receipt", 99);
    expect((await row(fake))?.state).toBe("processing");
    await markNotificationSkipped(fake.db, 1, "customer-receipt", 99);
    await markNotificationFailed(
      fake.db,
      1,
      "customer-receipt",
      99,
      new Error("x"),
    );
    expect((await row(fake))?.state).toBe("processing");

    await markNotificationSent(fake.db, 1, "customer-receipt", 1);
    expect(await row(fake)).toMatchObject({
      state: "sent",
      attempts: 1,
      lease_expires_at: null,
      last_error: null,
    });
    expect((await row(fake))?.sent_at).toBeTruthy();
    // Non-processing rows cannot be resent.
    await markNotificationSent(fake.db, 1, "customer-receipt", 1);
    expect((await row(fake))?.state).toBe("sent");

    // Skipped path.
    await queueNotification(fake.db, 1, "owner-notification");
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'pending', attempts = 0, next_attempt_at = NULL WHERE order_id = 1 AND kind = 'owner-notification'",
      )
      .run();
    expect(await claimNotification(fake.db, 1, "owner-notification")).toBe(1);
    await markNotificationSkipped(fake.db, 1, "owner-notification", 1);
    expect(await row(fake, "owner-notification")).toMatchObject({
      state: "skipped",
      lease_expires_at: null,
    });
    fake.close();
  });

  it("markNotificationFailed schedules retry with backoff and parks terminal/exhausted rows", async () => {
    const fake = claimDb();
    await claimNotification(fake.db, 1, "customer-receipt");
    await markNotificationFailed(
      fake.db,
      1,
      "customer-receipt",
      1,
      new Error("temporary"),
    );
    let failed = await row(fake);
    expect(failed).toMatchObject({
      state: "pending",
      attempts: 1,
      lease_expires_at: null,
      last_error: "temporary",
    });
    expect(failed?.next_attempt_at).toBeTruthy();

    // A second claim/failure increments attempts; at MAX_ATTEMPTS it dies.
    await fake.db
      .prepare(
        "UPDATE order_notifications SET next_attempt_at = NULL WHERE order_id = 1 AND kind = 'customer-receipt'",
      )
      .run();
    expect(await claimNotification(fake.db, 1, "customer-receipt")).toBe(2);
    await markNotificationFailed(
      fake.db,
      1,
      "customer-receipt",
      2,
      "boom",
      true,
    );
    failed = await row(fake);
    expect(failed).toMatchObject({
      state: "dead",
      attempts: 2,
      last_error: "boom",
      next_attempt_at: null,
    });

    // Exhausted attempts die even when not marked terminal; non-Error is stringified.
    await queueNotification(fake.db, 1, "order-shipped");
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'processing', attempts = ? WHERE order_id = 1 AND kind = 'order-shipped'",
      )
      .bind(MAX_ATTEMPTS)
      .run();
    await markNotificationFailed(
      fake.db,
      1,
      "order-shipped",
      MAX_ATTEMPTS,
      "plain string",
    );
    failed = await row(fake, "order-shipped");
    expect(failed).toMatchObject({
      state: "dead",
      last_error: "plain string",
      next_attempt_at: null,
    });
    // Error messages are truncated to 500 chars.
    await queueNotification(fake.db, 1, "guest-link-reissue:1");
    await fake.db
      .prepare(
        "UPDATE order_notifications SET state = 'processing', attempts = 1 WHERE order_id = 1 AND kind = 'guest-link-reissue:1'",
      )
      .run();
    await markNotificationFailed(
      fake.db,
      1,
      "guest-link-reissue:1",
      1,
      new Error("e".repeat(800)),
    );
    expect((await row(fake, "guest-link-reissue:1"))?.last_error).toHaveLength(
      500,
    );
    fake.close();
  });
});

describe("outboxStore fallback results", () => {
  it("returns empty/false defaults when D1 rows or meta are missing", async () => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({}),
      first: async () => null,
      run: async () => ({}),
    };
    const db = {
      prepare: () => stmt,
      batch: async () => [],
    } as unknown as import("@cloudflare/workers-types").D1Database;
    expect(await listUndeliveredKinds(db, 1)).toEqual([]);
    expect(await listFailedNotifications(db, 1)).toEqual([]);
    expect(await listStaleNotificationOrders(db, 25, 60)).toEqual([]);
    expect(await requeueDeadNotification(db, 1, "customer-receipt")).toBe(false);
    expect(await claimNotification(db, 1, "customer-receipt")).toBeNull();
  });
});
