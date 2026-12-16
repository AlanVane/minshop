import { beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type { RefundSyncInput } from "../payments/provider";

vi.mock("./db.ts", () => ({
  syncProviderRefund: vi.fn(),
  correctProviderRefund: vi.fn(),
  openRefundReview: vi.fn(),
  openReviewIfOverRefunded: vi.fn(),
  PROVIDER_REFUND_DECREASED: "provider_refund_decreased",
}));

import {
  correctProviderRefund,
  openRefundReview,
  openReviewIfOverRefunded,
  PROVIDER_REFUND_DECREASED,
  syncProviderRefund,
} from "./db.ts";
import { applyRefundEvent, persistRefundEvent } from "./sync";

type OrderRow = {
  id: number;
  currency: string;
  payment_method: string | null;
  amount_total_cents: number;
  provider_refunded_cents: number;
  external_refunded_cents: number;
  provider_payment_id?: string | null;
  provider_session_id?: string | null;
  session_id?: string | null;
  refunded_cents?: number;
  status?: string;
};

function fakeD1(initialOrders: OrderRow[]) {
  const orders: OrderRow[] = initialOrders.map((o) => ({ ...o }));
  const eventUpdates: Array<{ id: string; status: string }> = [];
  const backfills: Array<{ paymentId: string; sessionId: string }> = [];

  const prepare = (sql: string) => {
    let binds: unknown[] = [];
    const stmt = {
      bind(...args: unknown[]) {
        binds = args;
        return stmt;
      },
      async first() {
        if (
          sql.includes("FROM orders") &&
          sql.includes("provider_payment_id = ?")
        ) {
          const pid = binds[0] as string;
          const order = orders.find((o) => o.provider_payment_id === pid);
          if (!order) return null;
          if (sql.includes("provider_refunded_cents AS p")) {
            return {
              p: order.provider_refunded_cents,
              status: order.status ?? "paid",
            };
          }
          return order;
        }
        return null;
      },
      async run() {
        if (sql.startsWith("UPDATE refund_sync_events")) {
          const status = binds[0] as string;
          const eventId = binds[3] as string;
          eventUpdates.push({ id: eventId, status });
          return { meta: { changes: 1 } };
        }
        if (
          sql.includes("UPDATE orders SET provider_payment_id = ?") &&
          sql.includes("provider_session_id = ?")
        ) {
          const [paymentId, sessionId] = binds as string[];
          backfills.push({ paymentId, sessionId });
          const order = orders.find(
            (o) =>
              o.provider_session_id === sessionId &&
              o.provider_payment_id == null,
          );
          if (order) order.provider_payment_id = paymentId;
          return { meta: { changes: order ? 1 : 0 } };
        }
        return { meta: { changes: 1 } };
      },
    };
    return stmt;
  };

  return {
    db: { prepare } as unknown as D1Database,
    orders,
    eventUpdates,
    backfills,
  };
}

const input = (overrides: Partial<RefundSyncInput> = {}): RefundSyncInput => ({
  eventId: "ev_1",
  providerPaymentId: "pi_1",
  providerChargeId: "ch_1",
  cumulativeRefundedCents: 1200,
  currency: "GBP",
  ...overrides,
});

const orderRow = (overrides: Partial<OrderRow> = {}): OrderRow => ({
  id: 5,
  currency: "GBP",
  payment_method: "stripe",
  amount_total_cents: 2500,
  provider_refunded_cents: 0,
  external_refunded_cents: 0,
  provider_payment_id: "pi_1",
  refunded_cents: 0,
  status: "paid",
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(openReviewIfOverRefunded).mockResolvedValue(null);
});

describe("persistRefundEvent", () => {
  it("writes the event once with allow_decrease normalized to 0/1", async () => {
    const runs: unknown[][] = [];
    const db = {
      prepare() {
        return {
          bind(...args: unknown[]) {
            runs.push(args);
            return { run: async () => ({ meta: { changes: 1 } }) };
          },
        };
      },
    } as unknown as D1Database;

    await persistRefundEvent(db, "stripe", input({ allowDecrease: true }));
    expect(runs).toEqual([["ev_1", "stripe", "pi_1", "ch_1", 1200, "GBP", 1]]);
  });
});

describe("applyRefundEvent", () => {
  it("flags a currency mismatch for review and touches no totals", async () => {
    const { db, eventUpdates } = fakeD1([orderRow()]);

    const outcome = await applyRefundEvent(
      db,
      "stripe",
      input({ currency: "EUR" }),
    );

    expect(outcome).toEqual({
      status: "review",
      orderId: 5,
      reason: "currency_mismatch",
    });
    expect(openRefundReview).toHaveBeenCalledWith(db, 5, "currency_mismatch");
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "failed" }]);
    expect(syncProviderRefund).not.toHaveBeenCalled();
  });

  it("applies a downward correction on allowDecrease events and flags review", async () => {
    const { db, eventUpdates } = fakeD1([
      orderRow({ provider_refunded_cents: 1500 }),
    ]);
    vi.mocked(correctProviderRefund).mockResolvedValue({
      ok: true,
      corrected: true,
      correctionCents: -500,
      refundedCents: 1000,
      fullyRefunded: false,
      refund: { id: 9 } as never,
    });

    const outcome = await applyRefundEvent(
      db,
      "stripe",
      input({ cumulativeRefundedCents: 1000, allowDecrease: true }),
    );

    expect(outcome).toEqual({
      status: "review",
      orderId: 5,
      reason: PROVIDER_REFUND_DECREASED,
    });
    expect(correctProviderRefund).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        orderId: 5,
        cumulativeRefundedCents: 1000,
        idempotencyKey: "stripe:event:ev_1",
      }),
    );
    expect(syncProviderRefund).not.toHaveBeenCalled();
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "processed" }]);
  });

  it("falls through to the monotonic sync when the correction did not apply", async () => {
    const { db } = fakeD1([orderRow({ provider_refunded_cents: 1500 })]);
    vi.mocked(correctProviderRefund).mockResolvedValue({
      ok: true,
      corrected: false,
      refundedCents: 1500,
    });
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: false,
      refundedCents: 1500,
    });

    const outcome = await applyRefundEvent(
      db,
      "stripe",
      input({ cumulativeRefundedCents: 1000, allowDecrease: true }),
    );

    expect(outcome).toEqual({ status: "no_change", orderId: 5 });
    expect(syncProviderRefund).toHaveBeenCalledTimes(1);
  });

  it("leaves an uncorrelated event unmatched without calling the sync", async () => {
    const { db, eventUpdates } = fakeD1([]);

    const outcome = await applyRefundEvent(db, "stripe", input());

    expect(outcome).toEqual({ status: "unmatched" });
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "unmatched" }]);
    expect(syncProviderRefund).not.toHaveBeenCalled();
  });

  it("backfills a legacy order via findSessionIdForPayment then syncs", async () => {
    const { db, backfills } = fakeD1([
      orderRow({
        provider_payment_id: null,
        provider_session_id: "cs_legacy",
      }),
    ]);
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: true,
      deltaCents: 1200,
      refundedCents: 1200,
      fullyRefunded: false,
      refund: { id: 11 } as never,
    });

    const outcome = await applyRefundEvent(db, "stripe", input(), {
      findSessionIdForPayment: async () => "cs_legacy",
    });

    expect(backfills).toEqual([{ paymentId: "pi_1", sessionId: "cs_legacy" }]);
    expect(outcome).toEqual({
      status: "processed",
      orderId: 5,
      deltaCents: 1200,
      fullyRefunded: false,
    });
  });

  it("keeps the event queued when the correlation lookup throws", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { db } = fakeD1([]);

    const outcome = await applyRefundEvent(db, "stripe", input(), {
      findSessionIdForPayment: async () => {
        throw new Error("provider down");
      },
    });

    expect(outcome).toEqual({ status: "unmatched" });
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it("returns no_change for a known, non-advancing sync", async () => {
    const { db, eventUpdates } = fakeD1([orderRow()]);
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: false,
      refundedCents: 1200,
    });

    const outcome = await applyRefundEvent(db, "stripe", input());

    expect(outcome).toEqual({ status: "no_change", orderId: 5 });
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "processed" }]);
  });

  it("returns processed with the delta when money moved", async () => {
    const { db, eventUpdates } = fakeD1([orderRow()]);
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: true,
      deltaCents: 1200,
      refundedCents: 1200,
      fullyRefunded: false,
      refund: { id: 12 } as never,
    });

    const outcome = await applyRefundEvent(db, "stripe", input());

    expect(outcome).toEqual({
      status: "processed",
      orderId: 5,
      deltaCents: 1200,
      fullyRefunded: false,
    });
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "processed" }]);
    expect(syncProviderRefund).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        orderId: 5,
        cumulativeRefundedCents: 1200,
        idempotencyKey: "stripe:event:ev_1",
        providerEventId: "ev_1",
      }),
    );
  });

  it("returns review when the combined totals now exceed the order", async () => {
    const { db } = fakeD1([orderRow()]);
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: true,
      deltaCents: 1200,
      refundedCents: 1200,
      fullyRefunded: false,
      refund: { id: 13 } as never,
    });
    vi.mocked(openReviewIfOverRefunded).mockResolvedValue(
      "exceeds_order_total",
    );

    const outcome = await applyRefundEvent(db, "stripe", input());

    expect(outcome).toEqual({
      status: "review",
      orderId: 5,
      reason: "exceeds_order_total",
    });
  });

  it("treats a failed sync as unmatched", async () => {
    const { db, eventUpdates } = fakeD1([orderRow()]);
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: false,
      reason: "not_found",
    });

    const outcome = await applyRefundEvent(db, "stripe", input());

    expect(outcome).toEqual({ status: "unmatched" });
    expect(eventUpdates).toEqual([{ id: "ev_1", status: "unmatched" }]);
  });
});
