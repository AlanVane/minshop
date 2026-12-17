import { describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import { createFakeD1 } from "../../../../test/helpers/fakeD1";
import {
  createPendingPayment,
  getPendingByHash,
  getPendingByPublicId,
  listReviewPendingPayments,
  markPendingExpired,
  markPendingReviewed,
  markPendingSettled,
  pendingToPaidOrder,
  touchPendingExpiry,
  type PendingPayment,
} from "./pending.ts";
import { SNAPSHOT_ISSUE_RAW_MAX } from "../../orders/checkoutSnapshot.ts";

/** Base settled row — tests override the field under examination. */
function row(overrides: Partial<PendingPayment> = {}): PendingPayment {
  return {
    id: 1,
    public_id: "pub_123",
    payment_hash: "hash_abc",
    backend: "phoenixd",
    bolt11: null,
    amount_sat: 1000,
    amount_total_cents: 2500,
    currency: "GBP",
    email: "buyer@example.com",
    items: JSON.stringify([
      { id: 7, v: 3, q: 2, n: "Tee", p: 1000 },
      { id: 9, q: 1, n: "Sticker", p: 500 },
    ]),
    shipping_cents: 400,
    shipping_label: "Royal Mail 48",
    shipping_weight_grams: 350,
    delivery_method: "shipping",
    ship_address: null,
    reservation_id: "res_1",
    status: "settled",
    expires_at: null,
    created_at: "2026-12-16 00:00:00",
    ...overrides,
  };
}

describe("pendingToPaidOrder", () => {
  it("maps a healthy snapshot to the paid order header", () => {
    const order = pendingToPaidOrder(row());
    expect(order.providerSessionId).toBe("hash_abc");
    expect(order.publicId).toBe("pub_123");
    expect(order.reservationId).toBe("res_1");
    expect(order.settlePaymentHash).toBe("hash_abc");
    expect(order.email).toBe("buyer@example.com");
    expect(order.amountTotalCents).toBe(2500);
    expect(order.shippingCents).toBe(400);
    expect(order.shippingLabel).toBe("Royal Mail 48");
    expect(order.shippingWeightGrams).toBe(350);
    expect(order.deliveryMethod).toBe("shipping");
    expect(order.items).toEqual([
      {
        productId: 7,
        variantId: 3,
        name: "Tee",
        priceCents: 1000,
        quantity: 2,
      },
      {
        productId: 9,
        variantId: null,
        name: "Sticker",
        priceCents: 500,
        quantity: 1,
      },
    ]);
    expect(order.snapshotIssue).toBeNull();
  });

  it("records a snapshotIssue for a corrupt snapshot and logs it", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const order = pendingToPaidOrder(row({ items: "not json at all" }));
    expect(order.items).toEqual([]);
    expect(order.snapshotIssue).not.toBeNull();
    expect(order.snapshotIssue?.source).toBe("pending_payment");
    expect(order.snapshotIssue?.reference).toBe("pub_123");
    expect(order.snapshotIssue?.raw).toBe("not json at all");
    expect(err).toHaveBeenCalledOnce();
    expect(JSON.parse(err.mock.calls[0]![0] as string)).toMatchObject({
      event: "checkout_snapshot_parse_failed",
      publicId: "pub_123",
    });
    err.mockRestore();
  });

  it("truncates the corrupt raw payload to SNAPSHOT_ISSUE_RAW_MAX", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const order = pendingToPaidOrder(
      row({ items: "x".repeat(SNAPSHOT_ISSUE_RAW_MAX * 2) }),
    );
    expect(order.snapshotIssue?.raw).toHaveLength(SNAPSHOT_ISSUE_RAW_MAX);
    err.mockRestore();
  });

  it("degrades an invalid ship_address to null", () => {
    const order = pendingToPaidOrder(row({ ship_address: "{broken" }));
    expect(order.shippingAddress).toBeNull();
  });

  it("passes a valid ship_address through as the parsed address", () => {
    const order = pendingToPaidOrder(
      row({
        ship_address: JSON.stringify({ line1: "1 High St", country: "GB" }),
      }),
    );
    expect(order.shippingAddress).toEqual({
      line1: "1 High St",
      country: "GB",
    });
  });

  it("omits items and the snapshot issue when the row has no snapshot", () => {
    const order = pendingToPaidOrder(row({ items: null }));
    expect(order.items).toEqual([]);
    expect(order.snapshotIssue).toBeNull();
  });

  it("maps delivery_method: pickup, shipping, and legacy null", () => {
    expect(
      pendingToPaidOrder(row({ delivery_method: "pickup" })).deliveryMethod,
    ).toBe("pickup");
    expect(
      pendingToPaidOrder(row({ delivery_method: "shipping" })).deliveryMethod,
    ).toBe("shipping");
    expect(
      pendingToPaidOrder(row({ delivery_method: null })).deliveryMethod,
    ).toBeNull();
  });

  it("leaves reservationId undefined for legacy rows", () => {
    const order = pendingToPaidOrder(row({ reservation_id: null }));
    expect(order.reservationId).toBeUndefined();
  });
});

describe("pending payment storage", () => {
  const newRow = (
    overrides: Partial<Parameters<typeof createPendingPayment>[1]> = {},
  ) => ({
    publicId: "pub_1",
    paymentHash: "hash_1",
    backend: "phoenixd",
    bolt11: "lnbc1",
    amountSat: 1000,
    amountTotalCents: 2500,
    currency: "GBP",
    email: "buyer@example.com",
    itemsJson: "[]",
    expiresAt: "2026-12-17 00:00:00",
    ...overrides,
  });

  it("createPendingPayment applies defaults and round-trips every field", async () => {
    const fake = createFakeD1();
    await createPendingPayment(fake.db, newRow());
    const saved = await getPendingByPublicId(fake.db, "pub_1");
    expect(saved).toMatchObject({
      public_id: "pub_1",
      payment_hash: "hash_1",
      backend: "phoenixd",
      bolt11: "lnbc1",
      amount_sat: 1000,
      amount_total_cents: 2500,
      currency: "GBP",
      email: "buyer@example.com",
      items: "[]",
      shipping_cents: 0,
      shipping_label: null,
      shipping_weight_grams: null,
      delivery_method: null,
      ship_address: null,
      reservation_id: null,
      status: "pending",
      expires_at: "2026-12-17 00:00:00",
    });
    expect(await getPendingByHash(fake.db, "hash_1")).toEqual(saved);
    expect(await getPendingByPublicId(fake.db, "missing")).toBeNull();
    expect(await getPendingByHash(fake.db, "missing")).toBeNull();
    fake.close();
  });

  it("createPendingPayment persists shipping, address, and reservation fields", async () => {
    const fake = createFakeD1();
    await createPendingPayment(
      fake.db,
      newRow({
        publicId: "pub_2",
        paymentHash: "hash_2",
        shippingCents: 400,
        shippingLabel: "Royal Mail 48",
        shippingWeightGrams: 350,
        deliveryMethod: "shipping",
        shipAddressJson: '{"line1":"1 High St"}',
        reservationId: "res_2",
      }),
    );
    expect(await getPendingByPublicId(fake.db, "pub_2")).toMatchObject({
      shipping_cents: 400,
      shipping_label: "Royal Mail 48",
      shipping_weight_grams: 350,
      delivery_method: "shipping",
      ship_address: '{"line1":"1 High St"}',
      reservation_id: "res_2",
    });
    fake.close();
  });

  it("markPendingSettled and markPendingExpired only flip pending rows as intended", async () => {
    const fake = createFakeD1();
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_s", paymentHash: "hash_s" }),
    );
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_e", paymentHash: "hash_e" }),
    );

    await markPendingSettled(fake.db, "hash_s");
    expect((await getPendingByHash(fake.db, "hash_s"))?.status).toBe("settled");
    // expired is conditional on pending, so a settled row stays settled.
    await markPendingExpired(fake.db, "hash_s");
    expect((await getPendingByHash(fake.db, "hash_s"))?.status).toBe("settled");

    await markPendingExpired(fake.db, "hash_e");
    expect((await getPendingByHash(fake.db, "hash_e"))?.status).toBe("expired");
    await markPendingSettled(fake.db, "hash_e");
    expect((await getPendingByHash(fake.db, "hash_e"))?.status).toBe("settled");
    fake.close();
  });

  it("touchPendingExpiry updates only pending rows", async () => {
    const fake = createFakeD1();
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_p", paymentHash: "hash_p" }),
    );
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_d", paymentHash: "hash_d" }),
    );
    await markPendingSettled(fake.db, "hash_d");

    await touchPendingExpiry(fake.db, "hash_p", "2026-12-18 00:00:00");
    await touchPendingExpiry(fake.db, "hash_d", "2026-12-18 00:00:00");
    expect((await getPendingByHash(fake.db, "hash_p"))?.expires_at).toBe(
      "2026-12-18 00:00:00",
    );
    expect((await getPendingByHash(fake.db, "hash_d"))?.expires_at).toBe(
      "2026-12-17 00:00:00",
    );
    fake.close();
  });

  it("listReviewPendingPayments lists only review rows newest first with a limit", async () => {
    const fake = createFakeD1();
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_old", paymentHash: "hash_old" }),
    );
    await createPendingPayment(
      fake.db,
      newRow({ publicId: "pub_new", paymentHash: "hash_new" }),
    );
    await fake.db
      .prepare(
        "UPDATE pending_payments SET status = 'review', created_at = '2026-01-01 00:00:00' WHERE payment_hash = 'hash_old'",
      )
      .run();
    await fake.db
      .prepare(
        "UPDATE pending_payments SET status = 'review', created_at = '2026-01-02 00:00:00' WHERE payment_hash = 'hash_new'",
      )
      .run();

    const list = await listReviewPendingPayments(fake.db);
    expect(list.map((p) => p.payment_hash)).toEqual(["hash_new", "hash_old"]);
    expect(
      (await listReviewPendingPayments(fake.db, 1)).map((p) => p.payment_hash),
    ).toEqual(["hash_new"]);

    await expect(
      markPendingReviewed(fake.db, "hash_old", "refunded"),
    ).resolves.toBe(true);
    expect((await getPendingByHash(fake.db, "hash_old"))?.status).toBe(
      "refunded",
    );
    await expect(
      markPendingReviewed(fake.db, "hash_old", "expired"),
    ).resolves.toBe(false);
    await expect(
      markPendingReviewed(fake.db, "missing", "expired"),
    ).resolves.toBe(false);
    fake.close();
  });

  it("returns empty review lists and false when D1 omits results/meta", async () => {
    const stmt = {
      bind() {
        return stmt;
      },
      async all() {
        return {};
      },
      async run() {
        return {};
      },
    };
    const db = { prepare: () => stmt } as unknown as D1Database;
    expect(await listReviewPendingPayments(db)).toEqual([]);
    expect(await markPendingReviewed(db, "hash", "refunded")).toBe(false);
  });
});
