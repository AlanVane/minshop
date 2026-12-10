import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import { recordPaidWebhookOrder } from "./recordWebhook";
import { recordPaidOrder, getOrderByProviderSessionId } from "./db";
import {
  deliverOrderNotifications,
  sweepStaleNotifications,
} from "../email/outbox";
import { persistRefundEvent, applyRefundEvent } from "../refunds/sync";
import { sendRefundNotice } from "../refunds/notify";
import { getPaymentProvider } from "../payments";
import { getSettlementReservation } from "./reservations";
import { markPendingSettled } from "../payments/lightning/pending";

vi.mock("./db", () => ({
  recordPaidOrder: vi.fn(),
  getOrderByProviderSessionId: vi.fn(),
}));
vi.mock("../email/outbox", () => ({
  deliverOrderNotifications: vi.fn(),
  sweepStaleNotifications: vi.fn(),
}));
vi.mock("../refunds/sync", () => ({
  persistRefundEvent: vi.fn(),
  applyRefundEvent: vi.fn(),
}));
vi.mock("../refunds/notify", () => ({ sendRefundNotice: vi.fn() }));
vi.mock("../payments", () => ({ getPaymentProvider: vi.fn() }));
vi.mock("./reservations", () => ({
  getSettlementReservation: vi.fn(),
  markInventoryReservationPaymentPending: vi.fn(),
  markInventoryReservationTerminal: vi.fn(),
}));
vi.mock("../payments/lightning/pending", () => ({
  markPendingSettled: vi.fn(),
}));
vi.mock("../cache/purge", () => ({ purgeStockProductCache: vi.fn() }));

const paidOrder = {
  providerSessionId: "cs_test",
  email: "buyer@example.test",
  amountTotalCents: 1000,
  currency: "gbp",
};

const refundSync = {
  eventId: "ev_refund",
  providerPaymentId: "pi_test",
  cumulativeRefundedCents: 500,
  currency: "gbp",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(recordPaidOrder).mockResolvedValue(7);
  vi.mocked(getOrderByProviderSessionId).mockResolvedValue(null);
  vi.mocked(getSettlementReservation).mockResolvedValue(undefined as never);
  vi.mocked(markPendingSettled).mockResolvedValue(undefined);
  vi.mocked(persistRefundEvent).mockResolvedValue(undefined);
  vi.mocked(applyRefundEvent).mockResolvedValue({
    status: "processed",
    orderId: 3,
    deltaCents: 500,
    fullyRefunded: false,
  });
  vi.mocked(getPaymentProvider).mockResolvedValue({} as never);
});

describe("recordPaidWebhookOrder origin handling", () => {
  it("records an order with a null origin but leaves every notification pending", async () => {
    // A cron has no request origin. Recording is safe; sending is not, because
    // the email link would be a relative /order/... path. The rows stay pending
    // for a later origin-bearing delivery instead of being marked sent.
    await recordPaidWebhookOrder(
      { type: "checkout.session.completed", order: paidOrder },
      null,
      "stripe",
    );

    expect(recordPaidOrder).toHaveBeenCalledTimes(1);
    expect(deliverOrderNotifications).not.toHaveBeenCalled();
    expect(sweepStaleNotifications).not.toHaveBeenCalled();
  });

  it("delivers and sweeps when the origin is known", async () => {
    await recordPaidWebhookOrder(
      { type: "checkout.session.completed", order: paidOrder },
      "https://shop.test",
      "stripe",
    );

    expect(deliverOrderNotifications).toHaveBeenCalledTimes(1);
    expect(deliverOrderNotifications).toHaveBeenCalledWith(
      env.DB,
      7,
      "https://shop.test",
      undefined,
    );
    expect(sweepStaleNotifications).toHaveBeenCalledTimes(1);
    expect(sweepStaleNotifications).toHaveBeenCalledWith(
      env.DB,
      "https://shop.test",
    );
  });

  it("finishes a redelivery with a string origin but skips it for a null one", async () => {
    vi.mocked(recordPaidOrder).mockResolvedValue(null);
    vi.mocked(getOrderByProviderSessionId).mockResolvedValue({
      id: 9,
    } as never);

    await recordPaidWebhookOrder(
      { type: "checkout.session.completed", order: paidOrder },
      "https://shop.test",
      "stripe",
    );
    expect(deliverOrderNotifications).toHaveBeenCalledTimes(1);

    vi.mocked(deliverOrderNotifications).mockClear();
    await recordPaidWebhookOrder(
      { type: "checkout.session.completed", order: paidOrder },
      null,
      "stripe",
    );
    // The duplicate branch must not deliver with a null origin either.
    expect(deliverOrderNotifications).not.toHaveBeenCalled();
    expect(sweepStaleNotifications).not.toHaveBeenCalled();
  });

  it("applies a refund with a null origin but skips the customer notice", async () => {
    await recordPaidWebhookOrder(
      { type: "charge.refunded", refundSync },
      null,
      "stripe",
    );

    expect(persistRefundEvent).toHaveBeenCalledTimes(1);
    expect(applyRefundEvent).toHaveBeenCalledTimes(1);
    expect(sendRefundNotice).not.toHaveBeenCalled();
  });

  it("sends the refund notice when the origin is known", async () => {
    await recordPaidWebhookOrder(
      { type: "charge.refunded", refundSync },
      "https://shop.test",
      "stripe",
    );

    expect(sendRefundNotice).toHaveBeenCalledWith(3, 500, "https://shop.test");
  });
});

describe("recordPaidWebhookOrder redelivery safety net", () => {
  const reservedResult = {
    type: "checkout.session.completed",
    order: { ...paidOrder, reservationId: "ord_reserved" },
    settlePendingPaymentId: "pp_reserved",
  };

  it("throws when the reservation is gone and no order settled, so the provider retries", async () => {
    await expect(
      recordPaidWebhookOrder(
        reservedResult,
        "https://shop.test",
        "stripe",
      ),
    ).rejects.toThrow(/Missing or expired inventory reservation/);

    // Nothing was recorded or marked paid, so a retry can still settle it.
    expect(recordPaidOrder).not.toHaveBeenCalled();
    expect(markPendingSettled).not.toHaveBeenCalled();
    expect(deliverOrderNotifications).not.toHaveBeenCalled();
  });

  it("finishes a redelivery whose first delivery recorded the order", async () => {
    vi.mocked(getOrderByProviderSessionId).mockResolvedValue({ id: 9 } as never);

    await recordPaidWebhookOrder(
      reservedResult,
      "https://shop.test",
      "stripe",
    );

    expect(recordPaidOrder).not.toHaveBeenCalled();
    expect(markPendingSettled).toHaveBeenCalledWith(env.DB, "pp_reserved");
    expect(deliverOrderNotifications).toHaveBeenCalledWith(
      env.DB,
      9,
      "https://shop.test",
      undefined,
    );

    // The same redelivery with no origin still records nothing and sends nothing.
    vi.mocked(deliverOrderNotifications).mockClear();
    await recordPaidWebhookOrder(
      reservedResult,
      null,
      "stripe",
    );
    expect(deliverOrderNotifications).not.toHaveBeenCalled();
    expect(sweepStaleNotifications).not.toHaveBeenCalled();
  });

  it("persists and applies an unmatched refund without throwing or notifying", async () => {
    vi.mocked(applyRefundEvent).mockResolvedValue({ status: "unmatched" } as never);

    await expect(
      recordPaidWebhookOrder(
        { type: "charge.refunded", refundSync },
        "https://shop.test",
        "stripe",
      ),
    ).resolves.toBeUndefined();

    expect(persistRefundEvent).toHaveBeenCalledTimes(1);
    expect(applyRefundEvent).toHaveBeenCalledTimes(1);
    expect(sendRefundNotice).not.toHaveBeenCalled();
  });

  it("propagates a failed refund persist so the provider retries", async () => {
    vi.mocked(persistRefundEvent).mockRejectedValue(new Error("d1 unavailable"));

    await expect(
      recordPaidWebhookOrder(
        { type: "charge.refunded", refundSync },
        "https://shop.test",
        "stripe",
      ),
    ).rejects.toThrow("d1 unavailable");

    expect(applyRefundEvent).not.toHaveBeenCalled();
    expect(sendRefundNotice).not.toHaveBeenCalled();
  });
});
