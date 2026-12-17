import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  mintLightningOrder,
  createLightningProvider,
  type MintLightningOrderInput,
} from "./lightning-provider.ts";
import type { LightningBackend } from "./lightning/backend.ts";
import type { PendingPayment } from "./lightning/pending.ts";
import type { CreateCheckoutParams } from "./provider.ts";

const pending = vi.hoisted(() => ({
  created: [] as unknown[][],
  byHash: null as unknown,
}));
vi.mock("./lightning/pending.ts", () => ({
  createPendingPayment: (...args: unknown[]) => {
    pending.created.push(args);
    return Promise.resolve();
  },
  getPendingByHash: () => Promise.resolve(pending.byHash),
  pendingToPaidOrder: (p: PendingPayment) => ({
    providerSessionId: p.payment_hash,
    publicId: p.public_id,
    email: p.email,
    amountTotalCents: p.amount_total_cents,
    currency: p.currency,
    items: [],
    snapshotIssue: null,
    settlePaymentHash: p.payment_hash,
  }),
}));

const rate = vi.hoisted(() => ({ btc: 50_000 }));
vi.mock("./lightning/rate.ts", () => ({
  getBtcRate: () => Promise.resolve(rate.btc),
  fiatCentsToSats: (cents: number, fiatPerBtc: number, _currency: string) =>
    Math.ceil((cents * 100_000_000) / (100 * fiatPerBtc)),
}));

const config = vi.hoisted(() => ({
  storeName: "Minishop",
  currency: "GBP",
  payments: {
    lightning: { rateUrl: "https://rate/{currency}", invoiceExpiryMinutes: 15 },
  },
}));
vi.mock("../../config", () => ({ getConfig: () => config }));

function backend(): LightningBackend & {
  createInvoice: ReturnType<typeof vi.fn>;
  getIncoming: ReturnType<typeof vi.fn>;
  verifyWebhook: ReturnType<typeof vi.fn>;
} {
  return {
    name: "phoenixd",
    createInvoice: vi
      .fn()
      .mockResolvedValue({ bolt11: "lnbc1...", paymentHash: "hash1" }),
    getIncoming: vi.fn().mockResolvedValue({ paid: true }),
    verifyWebhook: vi
      .fn()
      .mockResolvedValue({ paymentHash: "hash1", paid: true }),
  };
}

function mintInput(
  overrides: Partial<MintLightningOrderInput> = {},
): MintLightningOrderInput {
  return {
    origin: "https://shop.test",
    publicId: "pub_123",
    currency: "GBP",
    subtotalCents: 2500,
    ...overrides,
  };
}

beforeEach(() => {
  pending.created = [];
  pending.byHash = null;
  rate.btc = 50_000;
});

describe("mintLightningOrder", () => {
  it("charges subtotal + shipping in sats and stores the pending row", async () => {
    const b = backend();
    const result = await mintLightningOrder(
      null as never,
      b,
      mintInput({ shippingCents: 400 }),
    );
    // 2900 GBP cents at 50k fiat/BTC → 2900·1e6/5e4 = 58000 sats
    expect(result.amountSat).toBe(58000);
    expect(result.payUrl).toBe("https://shop.test/pay/pub_123");
    expect(result.bolt11).toBe("lnbc1...");
    expect(result.paymentHash).toBe("hash1");

    const invoice = (b.createInvoice as ReturnType<typeof vi.fn>).mock
      .calls[0]![0];
    expect(invoice).toMatchObject({
      amountSat: 58000,
      externalId: "pub_123",
      expirySeconds: 900,
    });
    expect(invoice.webhookUrl).toBe("https://shop.test/api/webhook/lightning");
    expect(invoice.description).toContain("pub_123");

    expect(pending.created).toHaveLength(1);
    // createPendingPayment(db, NewPendingPayment)
    const row = pending.created[0]![1] as Record<string, unknown>;
    expect(row).toMatchObject({
      publicId: "pub_123",
      paymentHash: "hash1",
      backend: "phoenixd",
      bolt11: "lnbc1...",
      amountSat: 58000,
      amountTotalCents: 2900,
      currency: "GBP",
      shippingCents: 400,
      email: null,
      expiresAt: expect.any(String),
    });
  });

  it("addresses the pay URL by access token when present", async () => {
    const result = await mintLightningOrder(
      null as never,
      backend(),
      mintInput({ accessToken: "tok" }),
    );
    expect(result.payUrl).toBe("https://shop.test/pay/tok");
  });

  it("serializes a shipping address when supplied", async () => {
    await mintLightningOrder(
      null as never,
      backend(),
      mintInput({
        shippingAddress: {
          name: "A B",
          line1: "1 High St",
          line2: null,
          city: "London",
          state: null,
          postal: "N1",
          country: "GB",
        },
      }),
    );
    const row = pending.created[0]![1] as Record<string, unknown>;
    expect(row.shipAddressJson).toContain("1 High St");
  });
});

describe("createLightningProvider.createCheckout", () => {
  it("sums line items and returns the lightning metadata", async () => {
    const b = backend();
    const params: CreateCheckoutParams = {
      successUrl: "https://shop.test/thanks",
      cancelUrl: "https://shop.test/cart",
      lineItems: [
        { name: "Tee", currency: "GBP", amountCents: 1000, quantity: 2 },
        { name: "Sticker", currency: "GBP", amountCents: 500, quantity: 1 },
      ],
      metadata: { public_id: "pub_9", reservation_id: "res_9" },
    };
    const result = await createLightningProvider(
      null as never,
      b,
    ).createCheckout(params);
    expect(result.url).toBe("https://shop.test/pay/pub_9");
    expect(result.lightning?.amountSat).toBe(50000); // 2500 cents = £25 → £25/50k BTC = 50000 sats
    expect(result.lightning?.invoice).toBe("lnbc1...");
    expect(result.lightning?.paymentHash).toBe("hash1");
  });

  it("defaults currency, public id, and reservation when absent", async () => {
    const result = await createLightningProvider(
      null as never,
      backend(),
    ).createCheckout({
      successUrl: "https://shop.test/thanks",
      cancelUrl: "https://shop.test/cart",
      lineItems: [],
    });
    expect(result.url).toMatch(/^https:\/\/shop\.test\/pay\/[0-9a-f-]{36}$/);
    const row = pending.created[0]![1] as Record<string, unknown>;
    expect(row.currency).toBe("GBP");
    expect(row.reservationId).toBeNull();
  });
});

describe("createLightningProvider.verifyWebhook", () => {
  it("confirms settlement by re-polling the node, not the webhook", async () => {
    pending.byHash = { payment_hash: "hash1", public_id: "pub_9" };
    const b = backend();
    const result = await createLightningProvider(
      null as never,
      b,
    ).verifyWebhook("payload", new Headers());
    expect(result).toMatchObject({
      type: "lightning.paid",
      settlePendingPaymentId: "hash1",
    });
    expect(b.getIncoming).toHaveBeenCalledWith("hash1");
  });

  it("returns unconfirmed when the node has not settled", async () => {
    const b = backend();
    b.getIncoming.mockResolvedValue({ paid: false });
    expect(
      await createLightningProvider(null as never, b).verifyWebhook(
        "p",
        new Headers(),
      ),
    ).toEqual({
      type: "lightning.unconfirmed",
    });
  });

  it("returns unknown when no pending row exists", async () => {
    const b = backend();
    pending.byHash = null;
    expect(
      await createLightningProvider(null as never, b).verifyWebhook(
        "p",
        new Headers(),
      ),
    ).toEqual({
      type: "lightning.unknown",
    });
  });
});
