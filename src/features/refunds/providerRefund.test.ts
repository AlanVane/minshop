import { describe, expect, it, vi, beforeEach } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";

vi.mock("./db.ts", () => ({
  syncProviderRefund: vi.fn(),
  openReviewIfOverRefunded: vi.fn(),
}));

import { openReviewIfOverRefunded, syncProviderRefund } from "./db.ts";
import { syncProviderRefundWithReview } from "./providerRefund";

const db = {} as D1Database;
const input = {
  orderId: 5,
  cumulativeRefundedCents: 1200,
  provider: "stripe",
  idempotencyKey: "stripe:ev_1",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("syncProviderRefundWithReview", () => {
  it("does not open a review when the sync did not apply", async () => {
    const failed = { ok: false, reason: "not_found" } as const;
    vi.mocked(syncProviderRefund).mockResolvedValue(failed);

    const result = await syncProviderRefundWithReview(db, input);

    expect(result).toEqual({ synced: failed, conflict: null });
    expect(openReviewIfOverRefunded).not.toHaveBeenCalled();
  });

  it("checks for over-refund conflicts after an ok sync and returns the reason", async () => {
    const synced = { ok: true, advanced: false, refundedCents: 1200 } as const;
    vi.mocked(syncProviderRefund).mockResolvedValue(synced);
    vi.mocked(openReviewIfOverRefunded).mockResolvedValue(
      "exceeds_order_total",
    );

    const result = await syncProviderRefundWithReview(db, input);

    expect(result).toEqual({ synced, conflict: "exceeds_order_total" });
    expect(openReviewIfOverRefunded).toHaveBeenCalledWith(db, 5);
  });

  it("returns a null conflict when the review check finds nothing", async () => {
    vi.mocked(syncProviderRefund).mockResolvedValue({
      ok: true,
      advanced: true,
      deltaCents: 1200,
      refundedCents: 1200,
      fullyRefunded: false,
      refund: { id: 1 } as never,
    });
    vi.mocked(openReviewIfOverRefunded).mockResolvedValue(null);

    const result = await syncProviderRefundWithReview(db, input);

    expect(result.conflict).toBeNull();
    expect(result.synced.ok).toBe(true);
  });
});
