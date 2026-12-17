import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  createPendingPayment,
  getPendingByHash,
  pendingToPaidOrder,
} from "./lightning/pending";
import {
  assertChipCurrency,
  assertExpectedChipPurchase,
  classifyChipEvent,
  createChipProvider,
  retrieveChipPurchase,
  settleChipPurchase,
  verifyChipSignature,
} from "./chip";

vi.mock("./lightning/pending", () => ({
  createPendingPayment: vi.fn(),
  getPendingByHash: vi.fn(),
  pendingToPaidOrder: vi.fn(),
}));

/** Build an RSA PKCS#1 v1.5 keypair, exported as an SPKI PEM. */
async function makeKeypair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", pair.publicKey);
  const body = btoa(String.fromCharCode(...new Uint8Array(spki)));
  const pem = `-----BEGIN PUBLIC KEY-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----`;
  return { pair, pem };
}

async function sign(pair: CryptoKeyPair, payload: string): Promise<string> {
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(payload),
  );
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}

const PENDING = {
  payment_hash: "p-1",
  public_id: "ord_test",
  status: "pending",
  amount_total_cents: 2500,
  currency: "MYR",
};

const provider = (webhookPublicKey: string) =>
  createChipProvider({} as D1Database, {
    apiKey: "chip-key",
    brandId: "brand-1",
    webhookPublicKey,
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createPendingPayment).mockResolvedValue(undefined);
  vi.mocked(getPendingByHash).mockResolvedValue(null);
  vi.mocked(pendingToPaidOrder).mockReturnValue({
    providerSessionId: "p-1",
    publicId: "ord_test",
    email: null,
    amountTotalCents: 2500,
    currency: "MYR",
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("verifyChipSignature", () => {
  it("accepts a signature from the matching webhook key", async () => {
    const { pair, pem } = await makeKeypair();
    const body = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
    });
    expect(await verifyChipSignature(body, await sign(pair, body), pem)).toBe(
      true,
    );
  });

  it("rejects a signature made by a different key", async () => {
    const webhook = await makeKeypair();
    const merchant = await makeKeypair();
    const body = JSON.stringify({ event_type: "purchase.paid" });
    expect(
      await verifyChipSignature(
        body,
        await sign(merchant.pair, body),
        webhook.pem,
      ),
    ).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const { pair, pem } = await makeKeypair();
    const original = JSON.stringify({ event_type: "purchase.paid", id: "p-1" });
    const tampered = original.replace("p-1", "p-2");
    expect(
      await verifyChipSignature(tampered, await sign(pair, original), pem),
    ).toBe(false);
  });

  it("returns false for garbage instead of throwing", async () => {
    const { pem } = await makeKeypair();
    expect(await verifyChipSignature("{}", "not-base64!!", pem)).toBe(false);
    expect(await verifyChipSignature("{}", "aGVsbG8=", "not-a-pem")).toBe(
      false,
    );
  });
});

describe("classifyChipEvent", () => {
  it("settles only a paid/captured/settled purchase with a paid status", () => {
    expect(classifyChipEvent("purchase.paid", "paid")).toEqual({
      kind: "paid",
    });
    expect(classifyChipEvent("purchase.captured", "paid")).toEqual({
      kind: "paid",
    });
    expect(classifyChipEvent("purchase.settled", "settled")).toEqual({
      kind: "paid",
    });
  });

  it("never settles a paid event carrying a non-paid status", () => {
    expect(classifyChipEvent("purchase.paid", "error")).toEqual({
      kind: "other",
    });
    expect(classifyChipEvent("purchase.paid")).toEqual({ kind: "other" });
  });

  it("releases only terminal expired/cancelled purchases", () => {
    expect(classifyChipEvent("purchase.expired", "expired")).toEqual({
      kind: "release",
    });
    expect(classifyChipEvent("purchase.cancelled", "cancelled")).toEqual({
      kind: "release",
    });
  });

  it("leaves payment_failure alone so the buyer can retry", () => {
    expect(classifyChipEvent("purchase.payment_failure", "error")).toEqual({
      kind: "other",
    });
  });
});

describe("assertChipCurrency", () => {
  it("accepts MYR in any case and rejects everything else", () => {
    expect(() => assertChipCurrency("myr")).not.toThrow();
    expect(() => assertChipCurrency("MYR")).not.toThrow();
    expect(() => assertChipCurrency("GBP")).toThrow(/MYR/);
  });
});

describe("assertExpectedChipPurchase", () => {
  const expected = { amount_total_cents: 2500, currency: "MYR" };

  it("accepts a paid purchase that matches", () => {
    expect(() =>
      assertExpectedChipPurchase(expected, {
        status: "paid",
        purchase: { currency: "MYR", total: 2500 },
      }),
    ).not.toThrow();
  });

  it("rejects a non-paid status", () => {
    expect(() =>
      assertExpectedChipPurchase(expected, {
        status: "created",
        purchase: { currency: "MYR", total: 2500 },
      }),
    ).toThrow(/created/);
  });

  it("rejects an amount mismatch", () => {
    expect(() =>
      assertExpectedChipPurchase(expected, {
        status: "paid",
        purchase: { currency: "MYR", total: 2499 },
      }),
    ).toThrow(/total/);
  });

  it("rejects a currency mismatch", () => {
    expect(() =>
      assertExpectedChipPurchase(expected, {
        status: "paid",
        purchase: { currency: "SGD", total: 2500 },
      }),
    ).toThrow(/currency/);
  });

  it("rejects a purchase missing its details", () => {
    expect(() =>
      assertExpectedChipPurchase(expected, { status: "paid" }),
    ).toThrow(/missing total\/currency/);
  });

  it("reports a missing status as unknown", () => {
    expect(() => assertExpectedChipPurchase(expected, {})).toThrow(
      "CHIP purchase is unknown.",
    );
  });
});

describe("retrieveChipPurchase", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns undefined for a 204 response without parsing JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(
      retrieveChipPurchase({ apiKey: "chip-key", brandId: "brand-1" }, "p-1"),
    ).resolves.toBeUndefined();
  });
});

describe("createCheckout", () => {
  const params = {
    lineItems: [
      { name: "Tee", amountCents: 2000, currency: "MYR", quantity: 1 },
    ],
    successUrl: "https://shop.test/order/token",
    cancelUrl: "https://shop.test/cart",
    orderItemsJson: '[{"id":1}]',
    metadata: { public_id: "ord_test", reservation_id: "ord_test" },
    selectedShipping: {
      label: "J&T Express",
      amountCents: 500,
      weightGrams: 250,
      deliveryMethod: "shipping" as const,
      address: {
        name: "Buyer",
        line1: "1 Jalan Test",
        line2: null,
        city: "Kuala Lumpur",
        state: null,
        postal: "50000",
        country: "MY",
      },
      email: "buyer@example.com",
    },
  };

  it("sends redirects at the top level and prices shipping as a product line", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "p-1",
            checkout_url: "https://gate.chip-in.asia/p/p-1/",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await provider("pem").createCheckout(params as never);
    expect(result.url).toBe("https://gate.chip-in.asia/p/p-1/");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://gate.chip-in.asia/api/v1/purchases/");
    const body = JSON.parse(String(init.body));
    expect(body.brand_id).toBe("brand-1");
    expect(body.success_redirect).toBe("https://shop.test/order/token");
    expect(body.failure_redirect).toBe("https://shop.test/cart");
    expect(body.cancel_redirect).toBe("https://shop.test/cart");
    expect(body.purchase.success_redirect).toBeUndefined();
    expect(body.purchase.currency).toBe("MYR");
    expect(body.purchase.products).toEqual([
      { name: "Tee", price: 2000, quantity: "1" },
      { name: "J&T Express", price: 500, quantity: "1" },
    ]);
    expect(body.client.email).toBe("buyer@example.com");
    expect(createPendingPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        backend: "chip",
        paymentHash: "p-1",
        amountTotalCents: 2500,
        currency: "MYR",
        email: "buyer@example.com",
        expiresAt: expect.any(String),
      }),
    );
  });

  it("asks CHIP to collect an email when checkout has none", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "p-1",
            checkout_url: "https://gate.test/p/p-1/",
          }),
          {
            status: 201,
          },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await provider("pem").createCheckout({
      ...params,
      selectedShipping: undefined,
    } as never);
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(body.client).toEqual({});
    expect(body.purchase.request_client_details).toEqual(["email"]);
  });

  it("rejects a non-MYR store before calling CHIP", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider("pem").createCheckout({
        ...params,
        lineItems: [
          { name: "Tee", amountCents: 2000, currency: "GBP", quantity: 1 },
        ],
      } as never),
    ).rejects.toThrow(/MYR/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects mixed currencies and missing checkout ids", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: "p-1" }), {
          status: 201,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider("pem").createCheckout({
        ...params,
        lineItems: [
          { name: "Tee", amountCents: 2000, currency: "MYR", quantity: 1 },
          { name: "Cap", amountCents: 1000, currency: "USD", quantity: 1 },
        ],
      } as never),
    ).rejects.toThrow(/single currency/);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      provider("pem").createCheckout(params as never),
    ).rejects.toThrow(/no checkout URL/);
  });

  it("generates ids and defaults optional fields when metadata is absent", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "p-1",
            checkout_url: "https://gate.test/p/p-1/",
          }),
          { status: 201 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await provider("pem").createCheckout({
      lineItems: [
        { name: "Tee", amountCents: 2000, currency: "MYR", quantity: 1 },
      ],
      customerEmail: "buyer@example.com",
      successUrl: "https://shop.test/order/token",
      cancelUrl: "https://shop.test/cart",
    } as never);
    expect(createPendingPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        itemsJson: null,
        reservationId: null,
        shippingCents: 0,
      }),
    );
  });
});

describe("verifyWebhook", () => {
  it("settles a signed purchase.paid and backfills the buyer email", async () => {
    const { pair, pem } = await makeKeypair();
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const payload = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
      client: { email: "buyer@example.com" },
      purchase: { currency: "MYR", total: 2500 },
    });
    const result = await provider(pem).verifyWebhook(
      payload,
      new Headers({ "x-signature": await sign(pair, payload) }),
    );
    expect(result.type).toBe("chip.paid");
    expect(result.settlePendingPaymentId).toBe("p-1");
    expect(result.order?.email).toBe("buyer@example.com");
  });

  it("rejects a forged signature", async () => {
    const { pem } = await makeKeypair();
    const other = await makeKeypair();
    const payload = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
    });
    await expect(
      provider(pem).verifyWebhook(
        payload,
        new Headers({ "x-signature": await sign(other.pair, payload) }),
      ),
    ).rejects.toThrow(/signature/);
  });

  it("rejects an amount mismatch before creating an order", async () => {
    const { pair, pem } = await makeKeypair();
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const payload = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
      purchase: { currency: "MYR", total: 2400 },
    });
    await expect(
      provider(pem).verifyWebhook(
        payload,
        new Headers({ "x-signature": await sign(pair, payload) }),
      ),
    ).rejects.toThrow(/total/);
  });

  it("releases the hold on purchase.expired", async () => {
    const { pair, pem } = await makeKeypair();
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const payload = JSON.stringify({
      event_type: "purchase.expired",
      id: "p-1",
      status: "expired",
      purchase: { currency: "MYR", total: 2500 },
    });
    const result = await provider(pem).verifyWebhook(
      payload,
      new Headers({ "x-signature": await sign(pair, payload) }),
    );
    expect(result.releaseReservationId).toBe("ord_test");
    expect(result.order).toBeUndefined();
  });

  it("leaves a payment_failure hold in place for a retry", async () => {
    const { pair, pem } = await makeKeypair();
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const payload = JSON.stringify({
      event_type: "purchase.payment_failure",
      id: "p-1",
      status: "error",
    });
    const result = await provider(pem).verifyWebhook(
      payload,
      new Headers({ "x-signature": await sign(pair, payload) }),
    );
    expect(result.releaseReservationId).toBeUndefined();
    expect(result.order).toBeUndefined();
  });

  it("validates the signature header, public key, JSON body, and purchase id", async () => {
    const { pair, pem } = await makeKeypair();
    await expect(
      provider(pem).verifyWebhook("{}", new Headers()),
    ).rejects.toThrow(/missing X-Signature/);
    const payload = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
    });
    const signature = await sign(pair, payload);
    await expect(
      provider("").verifyWebhook(
        payload,
        new Headers({ "x-signature": signature }),
      ),
    ).rejects.toThrow(/public key/);
    const notJson = "not json";
    await expect(
      provider(pem).verifyWebhook(
        notJson,
        new Headers({ "x-signature": await sign(pair, notJson) }),
      ),
    ).rejects.toThrow(/not JSON/);
    const noId = JSON.stringify({
      event_type: "purchase.paid",
      status: "paid",
    });
    await expect(
      provider(pem).verifyWebhook(
        noId,
        new Headers({ "x-signature": await sign(pair, noId) }),
      ),
    ).rejects.toThrow(/missing the purchase id/);
  });

  it("rejects a purchase.paid event whose payload status is not paid", async () => {
    const { pair, pem } = await makeKeypair();
    for (const [status, message] of [
      [undefined, "missing"],
      ["error", "error"],
    ] as const) {
      const payload = JSON.stringify({
        event_type: "purchase.paid",
        id: "p-1",
        status,
      });
      await expect(
        provider(pem).verifyWebhook(
          payload,
          new Headers({ "x-signature": await sign(pair, payload) }),
        ),
      ).rejects.toThrow(`CHIP purchase.paid carried status ${message}.`);
    }
  });

  it("accepts a data wrapper, falls back to data.event_type, and handles unknown ids/events", async () => {
    const { pair, pem } = await makeKeypair();
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const wrapped = JSON.stringify({
      event_type: "purchase.paid",
      data: {
        id: "p-1",
        status: "paid",
        purchase: { currency: "MYR", total: 2500 },
      },
    });
    expect(
      await provider(pem).verifyWebhook(
        wrapped,
        new Headers({ "x-signature": await sign(pair, wrapped) }),
      ),
    ).toMatchObject({ type: "chip.paid", settlePendingPaymentId: "p-1" });

    vi.mocked(getPendingByHash).mockResolvedValue(null);
    const paidNoPending = JSON.stringify({
      event_type: "purchase.paid",
      id: "p-1",
      status: "paid",
      purchase: { currency: "MYR", total: 2500 },
    });
    expect(
      await provider(pem).verifyWebhook(
        paidNoPending,
        new Headers({ "x-signature": await sign(pair, paidNoPending) }),
      ),
    ).toEqual({ type: "chip.paid.unknown" });

    const dataEvent = JSON.stringify({
      data: { event_type: "purchase.expired", id: "p-1", status: "expired" },
    });
    expect(
      await provider(pem).verifyWebhook(
        dataEvent,
        new Headers({ "x-signature": await sign(pair, dataEvent) }),
      ),
    ).toEqual({
      type: "chip.purchase.expired",
      releaseReservationId: undefined,
    });

    const noEvent = JSON.stringify({ id: "p-1" });
    expect(
      await provider(pem).verifyWebhook(
        noEvent,
        new Headers({ "x-signature": await sign(pair, noEvent) }),
      ),
    ).toEqual({ type: "chip.unknown" });
  });
});

describe("settleChipPurchase", () => {
  it("cancels a still-payable purchase before releasing the hold", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "p-1", status: "created" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "p-1", status: "cancelled" }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "chip-key", brandId: "brand-1" },
      "p-1",
      { cancelUnpaid: true },
    );
    expect(result.releaseReservationId).toBe("ord_test");
    expect(result.type).toBe("chip.created.cancelled");
    const [cancelUrl, cancelInit] = fetchMock.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(cancelUrl).toBe(
      "https://gate.chip-in.asia/api/v1/purchases/p-1/cancel/",
    );
    expect(cancelInit.method).toBe("POST");
    // The re-read after the cancel must happen before the hold is released.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("settles a payment that landed before a successful cancel", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "p-1", status: "created" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "p-1",
            status: "paid",
            purchase: { currency: "MYR", total: 2500 },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "chip-key", brandId: "brand-1" },
      "p-1",
      { cancelUnpaid: true },
    );
    expect(result.type).toBe("chip.paid");
    expect(result.settlePendingPaymentId).toBe("p-1");
    expect(result.order?.publicId).toBe("ord_test");
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("re-reads after a failed cancel and settles a paid purchase", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "p-1", status: "created" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "purchase already paid" }), {
          status: 409,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "p-1",
            status: "paid",
            purchase: { currency: "MYR", total: 2500 },
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "chip-key", brandId: "brand-1" },
      "p-1",
      { cancelUnpaid: true },
    );
    expect(result.type).toBe("chip.paid");
    expect(result.order?.publicId).toBe("ord_test");
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("still releases when the post-cancel re-read fails", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "p-1", status: "created" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }))
      .mockRejectedValueOnce(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    const result = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "chip-key", brandId: "brand-1" },
      "p-1",
      { cancelUnpaid: true },
    );
    expect(result.type).toBe("chip.created.cancelled");
    expect(result.releaseReservationId).toBe("ord_test");
  });

  it("does not cancel on a return/webhook path", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ id: "p-1", status: "created" }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "chip-key", brandId: "brand-1" },
      "p-1",
    );
    expect(result.type).toBe("chip.created");
    expect(result.releaseReservationId).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns unknown for a missing pending row and replays a settled one", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(null);
    expect(
      await settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
      ),
    ).toEqual({ type: "chip.unknown" });

    vi.mocked(getPendingByHash).mockResolvedValue({
      ...PENDING,
      status: "settled",
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const replay = await settleChipPurchase(
      {} as D1Database,
      { apiKey: "k", brandId: "b" },
      "p-1",
    );
    expect(replay).toMatchObject({
      type: "chip.paid",
      settlePendingPaymentId: "p-1",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("settles a paid purchase and releases expired purchases directly", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: "p-1",
              status: "paid",
              purchase: { currency: "MYR", total: 2500 },
            }),
            { status: 200 },
          ),
      ),
    );
    expect(
      await settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
      ),
    ).toMatchObject({ type: "chip.paid", settlePendingPaymentId: "p-1" });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ id: "p-1", status: "expired" }), {
            status: 200,
          }),
      ),
    );
    expect(
      await settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
      ),
    ).toEqual({ type: "chip.expired", releaseReservationId: "ord_test" });
  });

  it("reports unknown statuses and throws the original cancel error when no payment landed", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(PENDING as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ id: "p-1" }), { status: 200 }),
      ),
    );
    expect(
      await settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
      ),
    ).toEqual({ type: "chip.unknown" });

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: "p-1", status: "created" }), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(new Response("conflict", { status: 409 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: "p-1", status: "created" }), {
            status: 200,
          }),
        ),
    );
    await expect(
      settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
        { cancelUnpaid: true },
      ),
    ).rejects.toThrow("failed (409)");

    // With no status at all, the cancel-success path reports chip.unknown.cancelled.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: "p-1" }), { status: 200 }),
        )
        .mockResolvedValueOnce(new Response("{}", { status: 200 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ id: "p-1" }), { status: 200 }),
        ),
    );
    expect(
      await settleChipPurchase(
        {} as D1Database,
        { apiKey: "k", brandId: "b" },
        "p-1",
        { cancelUnpaid: true },
      ),
    ).toEqual({
      type: "chip.unknown.cancelled",
      releaseReservationId: "ord_test",
    });
  });
});
