import { beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { I18n } from "../../../i18n/core";
import type { PendingPayment } from "../lightning/pending";
import type { StoreSettings } from "../../settings/db";

const pendingMock = vi.hoisted(() => ({
  markPendingSettled: vi.fn(),
  pendingToPaidOrder: vi.fn(),
}));
vi.mock("../lightning/pending", () => pendingMock);

const lightningMock = vi.hoisted(() => ({ getIncoming: vi.fn() }));
vi.mock("../lightning", () => ({
  getLightningBackend: vi.fn(async () => ({
    getIncoming: lightningMock.getIncoming,
  })),
}));

const ordersDb = vi.hoisted(() => ({
  getOrderByProviderSessionId: vi.fn(),
  recordPaidOrder: vi.fn(),
}));
vi.mock("../../orders/db", () => ordersDb);
vi.mock("../../orders/recordWebhook", () => ({
  recordPaidWebhookOrder: vi.fn(),
}));
vi.mock("../../email/outbox", () => ({
  deliverOrderNotifications: vi.fn(async () => {}),
}));
vi.mock("../../cache/purge", () => ({ purgeStockProductCache: vi.fn() }));

import { recordPaidWebhookOrder } from "../../orders/recordWebhook";
import { deliverOrderNotifications } from "../../email/outbox";
import { settleDemoCheckout, settleLightningOnLoad } from "./settle";

const testEnv = env as unknown as { DB: unknown };
testEnv.DB = {};

const i18n = {
  t: (key: string) => `<${key}>`,
  th: (key: string) => `<${key}>`,
  intl: undefined,
} as unknown as I18n;

function pending(overrides: Partial<PendingPayment> = {}): PendingPayment {
  return {
    id: 1,
    public_id: "pub_1",
    payment_hash: "hash_1",
    backend: "demo",
    bolt11: null,
    amount_sat: null,
    amount_total_cents: 2500,
    currency: "GBP",
    email: null,
    items: "[]",
    shipping_cents: 0,
    shipping_label: null,
    shipping_weight_grams: null,
    delivery_method: null,
    ship_address: null,
    reservation_id: null,
    status: "pending",
    expires_at: null,
    created_at: "2026-12-16 00:00:00",
    ...overrides,
  };
}

function form(entries: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  pendingMock.pendingToPaidOrder.mockImplementation((p: PendingPayment) => ({
    providerSessionId: p.payment_hash,
    publicId: p.public_id,
    email: p.email,
    amountTotalCents: p.amount_total_cents,
    currency: p.currency,
    items: [],
    snapshotIssue: null,
    settlePaymentHash: p.payment_hash,
  }));
  ordersDb.recordPaidOrder.mockResolvedValue(42);
  ordersDb.getOrderByProviderSessionId.mockResolvedValue(null);
  lightningMock.getIncoming.mockResolvedValue({ paid: true });
});

describe("settleDemoCheckout", () => {
  it("rejects an expired demo checkout before any DB work", async () => {
    const result = await settleDemoCheckout(
      pending({ expires_at: new Date(Date.now() - 1000).toISOString() }),
      form({ outcome: "approve", email: "a@b.co" }),
      "https://shop.test",
      undefined,
      undefined,
      i18n,
    );
    expect(result).toEqual({ declined: "<checkout.demo.expired>" });
    expect(recordPaidWebhookOrder).not.toHaveBeenCalled();
  });

  it("requires a valid email from the form or the pending row", async () => {
    const result = await settleDemoCheckout(
      pending({ email: "not-an-email" }),
      form({ outcome: "approve", email: "" }),
      "https://shop.test",
      undefined,
      undefined,
      i18n,
    );
    expect(result).toEqual({ declined: "<checkout.demo.emailRequired>" });
    expect(recordPaidWebhookOrder).not.toHaveBeenCalled();
  });

  it("approves by recording a demo-tagged paid webhook order", async () => {
    const waitUntil = vi.fn();
    const settings = { storeName: "S" } as StoreSettings;
    const result = await settleDemoCheckout(
      pending({ email: "old@example.com" }),
      form({ outcome: "approve", email: " new@example.com " }),
      "https://shop.test",
      settings,
      waitUntil,
      i18n,
    );
    expect(result).toEqual({ settled: true });
    expect(recordPaidWebhookOrder).toHaveBeenCalledTimes(1);
    const [event, origin, method, passedSettings, passedWait] = vi.mocked(
      recordPaidWebhookOrder,
    ).mock.calls[0]!;
    expect(event.type).toBe("demo.paid");
    expect((event as { order: { email: string } }).order.email).toBe(
      "new@example.com",
    );
    expect(origin).toBe("https://shop.test");
    expect(method).toBe("demo");
    expect(passedSettings).toBe(settings);
    expect(passedWait).toBe(waitUntil);
  });

  it("maps insufficient and other declines to distinct messages", async () => {
    const insuff = await settleDemoCheckout(
      pending({ email: "a@b.co" }),
      form({ outcome: "insufficient" }),
      "https://shop.test",
      undefined,
      undefined,
      i18n,
    );
    expect(insuff).toEqual({
      declined: "<checkout.demo.declinedInsufficient>",
    });

    const card = await settleDemoCheckout(
      pending({ email: "a@b.co" }),
      form({ outcome: "decline" }),
      "https://shop.test",
      undefined,
      undefined,
      i18n,
    );
    expect(card).toEqual({ declined: "<checkout.demo.declinedCard>" });
    expect(recordPaidWebhookOrder).not.toHaveBeenCalled();
  });
});

describe("settleLightningOnLoad", () => {
  it("returns false when the node reports unpaid", async () => {
    lightningMock.getIncoming.mockResolvedValue({ paid: false });
    expect(await settleLightningOnLoad(pending(), "https://shop.test")).toBe(
      false,
    );
    expect(ordersDb.recordPaidOrder).not.toHaveBeenCalled();
  });

  it("returns false when the node is unreachable", async () => {
    lightningMock.getIncoming.mockRejectedValue(new Error("timeout"));
    expect(await settleLightningOnLoad(pending(), "https://shop.test")).toBe(
      false,
    );
  });

  it("records the paid order, delivers notifications, and returns true", async () => {
    expect(await settleLightningOnLoad(pending(), "https://shop.test")).toBe(
      true,
    );
    expect(ordersDb.recordPaidOrder).toHaveBeenCalledTimes(1);
    expect(deliverOrderNotifications).toHaveBeenCalledWith(
      testEnv.DB,
      42,
      "https://shop.test",
      undefined,
    );
  });

  it("backgrounds notification delivery through waitUntil", async () => {
    const waitUntil = vi.fn();
    expect(
      await settleLightningOnLoad(
        pending(),
        "https://shop.test",
        undefined,
        waitUntil,
      ),
    ).toBe(true);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0]![0];
    expect(deliverOrderNotifications).toHaveBeenCalledTimes(1);
  });

  it("handles an already-settled redelivery by reusing the existing order", async () => {
    ordersDb.recordPaidOrder.mockResolvedValue(null);
    ordersDb.getOrderByProviderSessionId.mockResolvedValue({ id: 99 });
    expect(await settleLightningOnLoad(pending(), "https://shop.test")).toBe(
      true,
    );
    expect(pendingMock.markPendingSettled).toHaveBeenCalledWith(
      testEnv.DB,
      "hash_1",
    );
    expect(deliverOrderNotifications).toHaveBeenCalledWith(
      testEnv.DB,
      99,
      "https://shop.test",
      undefined,
    );
  });

  it("throws when no reservation/order exists to settle", async () => {
    ordersDb.recordPaidOrder.mockResolvedValue(null);
    ordersDb.getOrderByProviderSessionId.mockResolvedValue(null);
    await expect(
      settleLightningOnLoad(pending(), "https://shop.test"),
    ).rejects.toThrow(/no longer active/);
  });
});
