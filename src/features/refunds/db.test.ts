import { describe, expect, it } from "vitest";
import type { Order } from "../orders/db";
import { refundableCents, reversedRefundIds, type Refund } from "./db";

function order(overrides: Partial<Order> = {}): Order {
  return {
    amount_total_cents: 2500,
    refunded_cents: 0,
    ...overrides,
  } as Order;
}

function refund(overrides: Partial<Refund> = {}): Refund {
  return {
    id: 1,
    public_id: "rfnd_aaaaaaaaaa",
    order_id: 1,
    kind: "manual_external",
    status: "succeeded",
    amount_cents: 500,
    provider: null,
    provider_refund_id: null,
    provider_event_id: null,
    reason: null,
    note: null,
    created_by: null,
    idempotency_key: "k1",
    reverses_refund_id: null,
    created_at: "2026-12-16 00:00:00",
    updated_at: "2026-12-16 00:00:00",
    ...overrides,
  };
}

describe("refundableCents", () => {
  it("returns the remaining balance", () => {
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 1000 }),
      ),
    ).toBe(1500);
  });

  it("floors at zero when refunds exceed the total", () => {
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 3000 }),
      ),
    ).toBe(0);
    expect(
      refundableCents(
        order({ amount_total_cents: 2500, refunded_cents: 2500 }),
      ),
    ).toBe(0);
  });
});

describe("reversedRefundIds", () => {
  it("collects the id a manual_reversal points at", () => {
    const history = [
      refund({ id: 1 }),
      refund({ id: 2, kind: "manual_reversal", reverses_refund_id: 1 }),
    ];
    expect([...reversedRefundIds(history)]).toEqual([1]);
  });

  it("ignores reversals with no target and non-reversal kinds carrying a target", () => {
    const history = [
      refund({ id: 3, kind: "manual_reversal", reverses_refund_id: null }),
      refund({ id: 4, kind: "manual_external", reverses_refund_id: 7 }),
      refund({ id: 5, kind: "provider_sync", reverses_refund_id: 8 }),
      refund({ id: 6, kind: "demo", reverses_refund_id: 9 }),
      refund({ id: 10, kind: "provider_correction", reverses_refund_id: 11 }),
    ];
    expect(reversedRefundIds(history).size).toBe(0);
  });

  it("returns an empty set for an empty history", () => {
    expect(reversedRefundIds([]).size).toBe(0);
  });
});
