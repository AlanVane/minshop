import { describe, expect, it, vi } from "vitest";
import { pendingToPaidOrder, type PendingPayment } from "./pending.ts";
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
