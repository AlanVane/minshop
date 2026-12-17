import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  createPendingPayment,
  getPendingByHash,
  markPendingExpired,
  pendingToPaidOrder,
} from "./lightning/pending";
import {
  assertExpectedPaystackTransaction,
  createPaystackProvider,
  normalizePaystackReference,
  paystackAmount,
  paystackChargeAmount,
  paystackReference,
  paystackSupportsCurrency,
  settlePaystackTransaction,
  verifyPaystackWebhookSignature,
} from "./paystack";

vi.mock("./lightning/pending", () => ({
  createPendingPayment: vi.fn(),
  getPendingByHash: vi.fn(),
  markPendingExpired: vi.fn(),
  pendingToPaidOrder: vi.fn(),
}));

const ENCODER = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    ENCODER.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, ENCODER.encode(message)),
  );
  return [...signature]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const secretKey = "sk_test_paystack";
const webhookSecret = "whsec_test";
const reference = "ord-test";
const pending = {
  payment_hash: reference,
  public_id: "ord_test",
  backend: "paystack",
  status: "pending",
  amount_total_cents: 6500,
  currency: "NGN",
};

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ status: true, data }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function provider(webhook = webhookSecret) {
  return createPaystackProvider({} as D1Database, {
    secretKey,
    webhookSecret: webhook,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createPendingPayment).mockResolvedValue(undefined);
  vi.mocked(getPendingByHash).mockResolvedValue(null);
  vi.mocked(markPendingExpired).mockResolvedValue(undefined);
  vi.mocked(pendingToPaidOrder).mockReturnValue({
    providerSessionId: reference,
    publicId: "ord_test",
    email: null,
    amountTotalCents: 6500,
    currency: "NGN",
  } as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Paystack currency and amount", () => {
  it("accepts only Paystack currencies", () => {
    for (const code of ["NGN", "USD", "GHS", "ZAR", "KES", "XOF"]) {
      expect(paystackSupportsCurrency(code)).toBe(true);
    }
    expect(paystackSupportsCurrency("GBP")).toBe(false);
  });

  it("maps store minor units to Paystack subunits, including XOF ×100", () => {
    expect(paystackAmount(1999, "NGN")).toBe(1999);
    expect(paystackAmount(1999, "GHS")).toBe(1999);
    expect(paystackAmount(2500, "XOF")).toBe(250000);
  });

  it("enforces the per-currency minimum", () => {
    expect(paystackChargeAmount(5000, "NGN")).toBe(5000);
    expect(() => paystackChargeAmount(4999, "NGN")).toThrow(/at least/);
    expect(() => paystackChargeAmount(9, "GHS")).toThrow(/at least/);
    expect(() => paystackChargeAmount(1000, "GBP")).toThrow(/does not support/);
  });

  it("builds a Paystack-safe reference from the order public id", () => {
    expect(paystackReference("ord_abc123")).toBe("ord-abc123");
    expect(normalizePaystackReference("ORD-ABC123")).toBe("ord-abc123");
    expect(() => paystackReference("ord_bad space")).toThrow(/unsupported/);
  });
});

describe("Paystack webhook signatures", () => {
  it("accepts the modern timestamped header", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await hmacHex(webhookSecret, `${timestamp}.${payload}`);
    const headers = new Headers({
      "paystack-signature": `t=${timestamp},v1=whk_test:${signature}`,
    });
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        headers,
        secretKey,
        webhookSecret,
      ),
    ).toBe(true);
  });

  it("rejects a stale modern signature and a tampered body", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    const stale = Math.floor(Date.now() / 1000) - 301;
    const signature = await hmacHex(webhookSecret, `${stale}.${payload}`);
    const headers = new Headers({
      "paystack-signature": `t=${stale},v1=whk_test:${signature}`,
    });
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        headers,
        secretKey,
        webhookSecret,
      ),
    ).toBe(false);

    const fresh = Math.floor(Date.now() / 1000);
    const good = await hmacHex(webhookSecret, `${fresh}.${payload}`);
    expect(
      await verifyPaystackWebhookSignature(
        `${payload} `,
        new Headers({ "paystack-signature": `t=${fresh},v1=whk_test:${good}` }),
        secretKey,
        webhookSecret,
      ),
    ).toBe(false);
  });

  it("accepts the legacy HMAC header and falls back when the modern secret is absent", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    const legacy = await hmacHex(secretKey, payload);
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({ "x-paystack-signature": legacy }),
        secretKey,
      ),
    ).toBe(true);

    const timestamp = Math.floor(Date.now() / 1000);
    const modern = await hmacHex(webhookSecret, `${timestamp}.${payload}`);
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({
          "paystack-signature": `t=${timestamp},v1=whk_test:${modern}`,
          "x-paystack-signature": legacy,
        }),
        secretKey,
        undefined,
      ),
    ).toBe(true);
  });

  it("rejects a forged signature", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({
          "x-paystack-signature": await hmacHex("wrong", payload),
        }),
        secretKey,
      ),
    ).toBe(false);
  });

  it("rejects malformed signature hex and accepts a modern v1 without a key prefix", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({ "x-paystack-signature": "not-hex" }),
        secretKey,
      ),
    ).toBe(false);

    const timestamp = Math.floor(Date.now() / 1000);
    const signature = await hmacHex(webhookSecret, `${timestamp}.${payload}`);
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({ "paystack-signature": `t=${timestamp},v1=${signature}` }),
        secretKey,
        webhookSecret,
      ),
    ).toBe(true);
  });

  it("requires exactly one timestamp in the modern header", async () => {
    const payload = JSON.stringify({ event: "charge.success" });
    const timestamp = Math.floor(Date.now() / 1000);
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({ "paystack-signature": `v1=abc` }),
        secretKey,
        webhookSecret,
      ),
    ).toBe(false);
    expect(
      await verifyPaystackWebhookSignature(
        payload,
        new Headers({
          "paystack-signature": `t=${timestamp},t=${timestamp},v1=abc`,
        }),
        secretKey,
        webhookSecret,
      ),
    ).toBe(false);
  });
});

describe("assertExpectedPaystackTransaction", () => {
  const expected = {
    reference,
    amount_total_cents: 6500,
    currency: "NGN",
  };
  const good = {
    status: "success",
    reference,
    amount: 6500,
    currency: "NGN",
  };

  it("accepts a matching success", () => {
    expect(() =>
      assertExpectedPaystackTransaction(expected, good),
    ).not.toThrow();
  });

  it("rejects non-success, wrong amount, currency and reference", () => {
    expect(() =>
      assertExpectedPaystackTransaction(expected, {
        ...good,
        status: "failed",
      }),
    ).toThrow(/failed/);
    expect(() =>
      assertExpectedPaystackTransaction(expected, { ...good, amount: 6400 }),
    ).toThrow(/amount/);
    expect(() =>
      assertExpectedPaystackTransaction(expected, { ...good, currency: "GHS" }),
    ).toThrow(/currency/);
    expect(() =>
      assertExpectedPaystackTransaction(expected, {
        ...good,
        reference: "other",
      }),
    ).toThrow(/reference/);
  });

  it("reports a missing status as unknown rather than undefined", () => {
    expect(() =>
      assertExpectedPaystackTransaction(expected, {
        ...good,
        status: undefined,
      }),
    ).toThrow("Paystack transaction is unknown.");
  });
});

describe("createCheckout", () => {
  const checkout = {
    lineItems: [
      { name: "Tee", amountCents: 3000, currency: "NGN", quantity: 2 },
    ],
    customerEmail: "buyer@example.com",
    successUrl: "https://shop.test/order/token",
    cancelUrl: "https://shop.test/cart",
    orderItemsJson: '[{"id":1}]',
    metadata: { public_id: "ord_test", reservation_id: "ord_test" },
    selectedShipping: {
      label: "Courier",
      amountCents: 500,
      weightGrams: 250,
      deliveryMethod: "shipping" as const,
      address: {
        name: "Buyer",
        line1: "1 Test St",
        line2: null,
        city: "Lagos",
        state: null,
        postal: "100001",
        country: "NG",
      },
      email: "buyer@example.com",
    },
  };

  it("writes the pending row first, then initializes in Paystack subunits", async () => {
    const fetchMock = vi.fn(async () =>
      response({
        authorization_url: "https://checkout.paystack.com/test",
        reference,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await provider().createCheckout(checkout as never);
    expect(result.url).toBe("https://checkout.paystack.com/test");

    expect(createPendingPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        backend: "paystack",
        paymentHash: reference,
        amountTotalCents: 6500,
        currency: "NGN",
        email: "buyer@example.com",
        expiresAt: expect.any(String),
      }),
    );
    expect(
      vi.mocked(createPendingPayment).mock.invocationCallOrder[0],
    ).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.paystack.co/transaction/initialize");
    expect(JSON.parse(String(init.body))).toEqual({
      email: "buyer@example.com",
      amount: "6500",
      currency: "NGN",
      reference,
      callback_url: checkout.successUrl,
      metadata: {
        public_id: "ord_test",
        reservation_id: "ord_test",
        cancel_action: checkout.cancelUrl,
      },
    });
  });

  it("requires a valid email and a supported currency", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().createCheckout({
        ...checkout,
        customerEmail: "",
        selectedShipping: undefined,
      } as never),
    ).rejects.toThrow(/email/);
    await expect(
      provider().createCheckout({
        ...checkout,
        lineItems: [
          { name: "Tee", amountCents: 3000, currency: "GBP", quantity: 2 },
        ],
      } as never),
    ).rejects.toThrow(/does not support/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("expires the pending row when initialization fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 500 })),
    );
    await expect(provider().createCheckout(checkout as never)).rejects.toThrow(
      /failed/,
    );
    expect(markPendingExpired).toHaveBeenCalledWith(
      expect.anything(),
      reference,
    );
  });

  it("defaults optional fields and accepts a relative Paystack checkout URL", async () => {
    const fetchMock = vi.fn(async () =>
      response({ authorization_url: "checkout.paystack.com/abc" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await provider().createCheckout({
      lineItems: [
        { name: "Tee", amountCents: 5000, currency: "NGN", quantity: 1 },
      ],
      customerEmail: "buyer@example.com",
      successUrl: "https://shop.test/order/token",
      cancelUrl: "https://shop.test/cart",
    } as never);
    expect(result.url).toBe("https://checkout.paystack.com/abc");
    expect(createPendingPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        shippingCents: 0,
        itemsJson: null,
        shippingLabel: null,
        shippingWeightGrams: null,
        deliveryMethod: null,
        shipAddressJson: null,
        reservationId: null,
      }),
    );
    const body = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(body.metadata.reservation_id).toBe(body.metadata.public_id);
  });

  it("uses the shipping email when customerEmail is absent and rejects a missing email", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          authorization_url: "https://checkout.paystack.com/abc",
          reference: "ord-test",
        }),
      ),
    );
    await provider().createCheckout({
      ...checkout,
      customerEmail: undefined,
    } as never);
    expect(createPendingPayment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ email: "buyer@example.com" }),
    );
    await expect(
      provider().createCheckout({
        ...checkout,
        customerEmail: undefined,
        selectedShipping: undefined,
      } as never),
    ).rejects.toThrow(/email/);
  });

  it("rejects mixed currencies, missing URLs, mismatched references, and unexpected hosts", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await expect(
      provider().createCheckout({
        ...checkout,
        lineItems: [
          { name: "Tee", amountCents: 3000, currency: "NGN", quantity: 1 },
          { name: "Cap", amountCents: 1000, currency: "USD", quantity: 1 },
        ],
      } as never),
    ).rejects.toThrow("single currency");

    const caseFor = async (data: unknown, error: RegExp) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response(data)),
      );
      await expect(
        provider().createCheckout(checkout as never),
      ).rejects.toThrow(error);
    };
    await caseFor({ reference }, /no checkout URL/);
    await caseFor(
      {
        authorization_url: "https://checkout.paystack.com/x",
        reference: "other",
      },
      /different transaction reference/,
    );
    await caseFor(
      { authorization_url: "https://evil.example/x" },
      /unexpected checkout URL/,
    );
  });

  it("surfaces Paystack API rejections with the message or unknown error", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    const payload = JSON.stringify({
      event: "charge.success",
      data: { reference },
    });
    const signature = await hmacHex(secretKey, payload);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: false, message: "bad key" }), {
            status: 200,
          }),
      ),
    );
    await expect(
      provider().verifyWebhook(
        payload,
        new Headers({ "x-paystack-signature": signature }),
      ),
    ).rejects.toThrow("Paystack rejected the request: bad key");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: true, data: null }), {
            status: 200,
          }),
      ),
    );
    await expect(
      settlePaystackTransaction({} as D1Database, { secretKey }, reference),
    ).rejects.toThrow("Paystack rejected the request: unknown error");
  });
});

describe("verifyWebhook", () => {
  const payload = JSON.stringify({
    event: "charge.success",
    data: { reference },
  });

  it("verifies the signed event against the provider, not the body", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    const fetchMock = vi.fn(async () =>
      response({
        id: 123,
        status: "success",
        reference,
        amount: 6500,
        currency: "NGN",
        customer: { email: "buyer@example.com" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await provider().verifyWebhook(
      payload,
      new Headers({
        "x-paystack-signature": await hmacHex(secretKey, payload),
      }),
    );
    expect(result.type).toBe("paystack.paid");
    expect(result.settlePendingPaymentId).toBe(reference);
    expect(result.order?.email).toBe("buyer@example.com");
    expect(result.order?.providerPaymentId).toBe("123");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.paystack.co/transaction/verify/ord-test",
      expect.anything(),
    );
  });

  it("rejects a forged signature before calling Paystack", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().verifyWebhook(
        payload,
        new Headers({ "x-paystack-signature": "a".repeat(128) }),
      ),
    ).rejects.toThrow(/signature/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ignores non-successful events", async () => {
    const other = JSON.stringify({ event: "transfer.success", data: {} });
    const result = await provider().verifyWebhook(
      other,
      new Headers({ "x-paystack-signature": await hmacHex(secretKey, other) }),
    );
    expect(result.type).toBe("paystack.transfer.success");
  });

  it("rejects an amount mismatch from the verify endpoint", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          status: "success",
          reference,
          amount: 6400,
          currency: "NGN",
        }),
      ),
    );
    await expect(
      provider().verifyWebhook(
        payload,
        new Headers({
          "x-paystack-signature": await hmacHex(secretKey, payload),
        }),
      ),
    ).rejects.toThrow(/amount/);
  });

  it("ignores events without a name and references that are missing or blank", async () => {
    const noName = JSON.stringify({ data: {} });
    expect(
      await provider().verifyWebhook(
        noName,
        new Headers({
          "x-paystack-signature": await hmacHex(secretKey, noName),
        }),
      ),
    ).toEqual({ type: "paystack.ignored" });

    for (const body of [
      JSON.stringify({ event: "charge.success", data: {} }),
      JSON.stringify({ event: "charge.success", data: { reference: "   " } }),
    ]) {
      expect(
        await provider().verifyWebhook(
          body,
          new Headers({
            "x-paystack-signature": await hmacHex(secretKey, body),
          }),
        ),
      ).toEqual({ type: "paystack.unknown" });
    }
  });

  it("keeps an existing order email and falls back to the pending hash when the transaction has no id", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    vi.mocked(pendingToPaidOrder).mockReturnValue({
      providerSessionId: reference,
      publicId: "ord_test",
      email: "existing@example.com",
      amountTotalCents: 6500,
      currency: "NGN",
    } as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          status: "success",
          reference,
          amount: 6500,
          currency: "NGN",
          id: undefined,
        }),
      ),
    );
    const result = await provider().verifyWebhook(
      payload,
      new Headers({
        "x-paystack-signature": await hmacHex(secretKey, payload),
      }),
    );
    expect(result.order?.email).toBe("existing@example.com");
    expect(result.order?.providerPaymentId).toBe(reference);

    vi.mocked(pendingToPaidOrder).mockReturnValue({
      providerSessionId: reference,
      publicId: "ord_test",
      email: null,
      amountTotalCents: 6500,
      currency: "NGN",
    } as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response({
          status: "success",
          reference,
          amount: 6500,
          currency: "NGN",
        }),
      ),
    );
    const anonymous = await provider().verifyWebhook(
      payload,
      new Headers({
        "x-paystack-signature": await hmacHex(secretKey, payload),
      }),
    );
    expect(anonymous.order?.email).toBeNull();
  });
});

describe("settlePaystackTransaction", () => {
  it("releases abandoned and reversed transactions", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ status: "abandoned", reference })),
    );
    const result = await settlePaystackTransaction(
      {} as D1Database,
      { secretKey },
      reference,
    );
    expect(result.releaseReservationId).toBe("ord_test");
  });

  it("keeps failed/ongoing transactions held for the sweep", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ status: "failed", reference })),
    );
    const result = await settlePaystackTransaction(
      {} as D1Database,
      { secretKey },
      reference,
    );
    expect(result.releaseReservationId).toBeUndefined();
    expect(result.order).toBeUndefined();
  });

  it("returns unknown for a missing or non-Paystack pending row", async () => {
    expect(
      await settlePaystackTransaction(
        {} as D1Database,
        { secretKey },
        reference,
      ),
    ).toEqual({ type: "paystack.unknown" });
    vi.mocked(getPendingByHash).mockResolvedValue({
      ...pending,
      backend: "stripe",
    } as never);
    expect(
      await settlePaystackTransaction(
        {} as D1Database,
        { secretKey },
        reference,
      ),
    ).toEqual({ type: "paystack.unknown" });
  });

  it("returns the recorded order for an already-settled replay without fetching", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue({
      ...pending,
      status: "settled",
    } as never);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await settlePaystackTransaction(
      {} as D1Database,
      { secretKey },
      reference,
    );
    expect(result.type).toBe("paystack.paid");
    expect(result.settlePendingPaymentId).toBe(reference);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports transactions with no status as unknown", async () => {
    vi.mocked(getPendingByHash).mockResolvedValue(pending as never);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response({ reference })),
    );
    const result = await settlePaystackTransaction(
      {} as D1Database,
      { secretKey },
      reference,
    );
    expect(result).toEqual({ type: "paystack.unknown" });
  });
});

describe("refund", () => {
  it("asks Paystack for a full refund by transaction reference", async () => {
    const fetchMock = vi.fn(async () => response({ id: 1 }));
    vi.stubGlobal("fetch", fetchMock);
    await provider().refund?.(reference);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.paystack.co/refund");
    expect(JSON.parse(String(init.body))).toEqual({
      transaction: reference,
      reference: `refund-${reference}`,
    });
  });
});
