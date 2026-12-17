import { afterEach, describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import {
  assertExpectedSumUpCheckout,
  createSumUpProvider,
  retrieveSumUpCheckout,
  settleSumUpCheckout,
  sumupAmountValue,
} from "./sumup";
import { methodBlockedByTax } from "./index";
import type { StoreSettings } from "../settings/db";
import type { PendingPayment } from "./lightning/pending";

const pendingState = vi.hoisted(() => ({
  byHash: null as unknown,
  order: null as unknown,
}));
vi.mock("./lightning/pending", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lightning/pending")>();
  return {
    ...actual,
    getPendingByHash: vi.fn(async () => pendingState.byHash),
    pendingToPaidOrder: vi.fn(
      (p: PendingPayment) =>
        pendingState.order ?? {
          providerSessionId: p.payment_hash,
          publicId: p.public_id,
          email: p.email,
          amountTotalCents: p.amount_total_cents,
          currency: p.currency,
          items: [],
          snapshotIssue: null,
          settlePaymentHash: p.payment_hash,
        },
    ),
  };
});

function captureDb() {
  const binds: unknown[][] = [];
  const db = {
    prepare(_sql: string) {
      return {
        bind(...args: unknown[]) {
          binds.push(args);
          return {
            async run() {
              return { success: true };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, binds };
}

function stubFetch(...responses: Array<Response>) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sumupAmountValue", () => {
  it("formats two-decimal currencies", () => {
    expect(sumupAmountValue(1999, "gbp")).toBe(19.99);
    expect(sumupAmountValue(100, "eur")).toBe(1);
  });

  it("formats zero-decimal currencies", () => {
    expect(sumupAmountValue(1500, "jpy")).toBe(1500);
  });
});

describe("assertExpectedSumUpCheckout", () => {
  const expected = { amount_total_cents: 2500, currency: "GBP" };

  it("accepts a PAID checkout that matches", () => {
    expect(() =>
      assertExpectedSumUpCheckout(expected, {
        status: "PAID",
        amount: 25,
        currency: "GBP",
      }),
    ).not.toThrow();
  });

  it("reports a missing status and missing amount/currency explicitly", () => {
    expect(() => assertExpectedSumUpCheckout(expected, {})).toThrow(
      "SumUp checkout is unknown.",
    );
    expect(() =>
      assertExpectedSumUpCheckout(expected, { status: "PAID" }),
    ).toThrow("missing amount/currency");
  });

  it("rejects non-PAID status", () => {
    expect(() =>
      assertExpectedSumUpCheckout(expected, {
        status: "PENDING",
        amount: 25,
        currency: "GBP",
      }),
    ).toThrow(/PENDING/i);
  });

  it("rejects amount mismatch", () => {
    expect(() =>
      assertExpectedSumUpCheckout(expected, {
        status: "PAID",
        amount: 24.99,
        currency: "GBP",
      }),
    ).toThrow(/amount/);
  });

  it("rejects currency mismatch", () => {
    expect(() =>
      assertExpectedSumUpCheckout(expected, {
        status: "PAID",
        amount: 25,
        currency: "EUR",
      }),
    ).toThrow(/currency/);
  });
});

describe("methodBlockedByTax", () => {
  it("blocks SumUp only when automatic tax is on", () => {
    expect(
      methodBlockedByTax("sumup", { taxEnabled: true } as StoreSettings),
    ).toBe(true);
    expect(
      methodBlockedByTax("sumup", { taxEnabled: false } as StoreSettings),
    ).toBe(false);
    expect(
      methodBlockedByTax("stripe", { taxEnabled: true } as StoreSettings),
    ).toBe(false);
  });
});

const config = { apiKey: "sumup_key", merchantCode: "M123" };

const pendingRow = (overrides: Partial<PendingPayment> = {}): PendingPayment =>
  ({
    id: 1,
    public_id: "pub_9",
    payment_hash: "chk_9",
    backend: "sumup",
    bolt11: null,
    amount_sat: null,
    amount_total_cents: 2400,
    currency: "GBP",
    email: "buyer@example.com",
    items: "[]",
    shipping_cents: 400,
    shipping_label: null,
    shipping_weight_grams: null,
    delivery_method: null,
    ship_address: null,
    reservation_id: "res_9",
    status: "pending",
    expires_at: null,
    created_at: "2026-12-16 00:00:00",
    ...overrides,
  }) as PendingPayment;

describe("createSumUpProvider.createCheckout", () => {
  it("creates a hosted checkout and writes the pending row", async () => {
    const fetchMock = stubFetch(
      jsonResponse({
        id: "chk_9",
        hosted_checkout_url: "https://pay.sumup.test/chk_9",
      }),
    );
    const { db, binds } = captureDb();
    const provider = createSumUpProvider(db, config);

    const result = await provider.createCheckout({
      lineItems: [
        { name: "Tee", amountCents: 1000, currency: "gbp", quantity: 2 },
      ],
      successUrl: "https://shop.test/thanks?x=1",
      cancelUrl: "https://shop.test/cart",
      metadata: { public_id: "pub_9", reservation_id: "res_9" },
      orderItemsJson: "[]",
      selectedShipping: {
        label: "Standard",
        amountCents: 400,
        weightGrams: 350,
        deliveryMethod: "shipping",
        email: "buyer@example.com",
        address: {
          name: "A B",
          line1: "1 High St",
          line2: null,
          city: "London",
          state: null,
          postal: "N1",
          country: "GB",
        },
      },
    });

    expect(result).toEqual({ url: "https://pay.sumup.test/chk_9" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.sumup.com/v0.1/checkouts");
    expect(init.method).toBe("POST");
    expect((init.headers as Headers).get("authorization")).toBe(
      "Bearer sumup_key",
    );
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      checkout_reference: "pub_9",
      amount: 24,
      currency: "GBP",
      merchant_code: "M123",
      description: "Order pub_9",
      return_url: "https://shop.test/api/webhook/sumup",
      hosted_checkout: { enabled: true },
    });
    const redirect = new URL(body.redirect_url);
    expect(`${redirect.origin}${redirect.pathname}`).toBe(
      "https://shop.test/api/sumup/return",
    );
    expect(redirect.searchParams.get("success")).toBe(
      "https://shop.test/thanks?x=1",
    );
    expect(redirect.searchParams.get("ref")).toBe("pub_9");

    expect(binds).toHaveLength(1);
    const row = binds[0]!;
    expect(row[0]).toBe("pub_9");
    expect(row[1]).toBe("chk_9");
    expect(row[2]).toBe("sumup");
    expect(row[5]).toBe(2400);
    expect(row[6]).toBe("GBP");
    expect(row[7]).toBe("buyer@example.com");
    expect(row[8]).toBe("[]");
    expect(row[9]).toBe(400);
    expect(row[10]).toBe("Standard");
    expect(row[11]).toBe(350);
    expect(row[12]).toBe("shipping");
    expect(row[13]).toBe(
      JSON.stringify({
        name: "A B",
        line1: "1 High St",
        line2: null,
        city: "London",
        state: null,
        postal: "N1",
        country: "GB",
      }),
    );
    expect(row[14]).toEqual(expect.any(String));
    expect(row[15]).toBe("res_9");
  });

  it("rejects a mixed-currency cart before calling SumUp", async () => {
    const fetchMock = stubFetch();
    const provider = createSumUpProvider(captureDb().db, config);
    await expect(
      provider.createCheckout({
        lineItems: [
          { name: "A", amountCents: 100, currency: "gbp", quantity: 1 },
          { name: "B", amountCents: 100, currency: "eur", quantity: 1 },
        ],
        successUrl: "https://shop.test/ok",
        cancelUrl: "https://shop.test/cancel",
      }),
    ).rejects.toThrow("single currency");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws when SumUp returns no hosted URL or id", async () => {
    stubFetch(jsonResponse({ id: "chk_1" }));
    const provider = createSumUpProvider(captureDb().db, config);
    await expect(
      provider.createCheckout({
        lineItems: [
          { name: "A", amountCents: 100, currency: "gbp", quantity: 1 },
        ],
        successUrl: "https://shop.test/ok",
        cancelUrl: "https://shop.test/cancel",
      }),
    ).rejects.toThrow("no hosted checkout URL");
  });

  it("throws with status and body text on a non-2xx SumUp response", async () => {
    stubFetch(
      new Response("merchant disabled", {
        status: 403,
      }),
    );
    const provider = createSumUpProvider(captureDb().db, config);
    await expect(
      provider.createCheckout({
        lineItems: [
          { name: "A", amountCents: 100, currency: "gbp", quantity: 1 },
        ],
        successUrl: "https://shop.test/ok",
        cancelUrl: "https://shop.test/cancel",
      }),
    ).rejects.toThrow("SumUp /v0.1/checkouts failed (403): merchant disabled");
  });

  it("defaults currency and optional fields for a minimal checkout", async () => {
    stubFetch(
      jsonResponse({
        id: "chk_1",
        hosted_checkout_url: "https://pay.sumup.test/chk_1",
      }),
    );
    const captured = captureDb();
    const provider = createSumUpProvider(captured.db, config);
    await provider.createCheckout({
      lineItems: [],
      successUrl: "https://shop.test/ok",
      cancelUrl: "https://shop.test/cancel",
    });
    const row = captured.binds[0]!;
    expect(row[6]).toBe("EUR");
    expect(row[7]).toBeNull();
    expect(row[8]).toBeNull();
    expect(row[9]).toBe(0);
    expect(row[10]).toBeNull();
    expect(row[11]).toBeNull();
    expect(row[12]).toBeNull();
    expect(row[13]).toBeNull();
    expect(row[15]).toBeNull();
  });

  it("handles a 204 response without JSON", async () => {
    stubFetch(new Response(null, { status: 204 }));
    await expect(
      retrieveSumUpCheckout(config, "chk_1"),
    ).resolves.toBeUndefined();
  });
});

describe("settleSumUpCheckout", () => {
  const db = captureDb().db;

  it("returns unknown when there is no pending row", async () => {
    pendingState.byHash = null;
    const fetchMock = stubFetch();
    expect(await settleSumUpCheckout(db, config, "chk_missing")).toEqual({
      type: "sumup.unknown",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("re-emits a paid result for an already-settled row without re-fetching", async () => {
    pendingState.byHash = pendingRow({ status: "settled" });
    const fetchMock = stubFetch();
    const result = await settleSumUpCheckout(db, config, "chk_9");
    expect(result.type).toBe("sumup.paid");
    expect(result.settlePendingPaymentId).toBe("chk_9");
    expect(result.order?.publicId).toBe("pub_9");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports pending and unknown-status checkouts without releasing", async () => {
    pendingState.byHash = {
      payment_hash: "chk_1",
      public_id: "ord_1",
      backend: "sumup",
      status: "pending",
      amount_total_cents: 2500,
      currency: "GBP",
    };
    stubFetch(jsonResponse({ id: "chk_1" }));
    const result = await settleSumUpCheckout(db, config, "chk_1");
    expect(result.type).toBe("sumup.pending");
    expect(result.releaseReservationId).toBeUndefined();
  });

  it("fails closed on a non-PAID status and releases failed/expired holds", async () => {
    pendingState.byHash = pendingRow({ status: "pending" });

    stubFetch(jsonResponse({ status: "PENDING" }));
    expect(await settleSumUpCheckout(db, config, "chk_9")).toEqual({
      type: "sumup.pending",
      releaseReservationId: undefined,
    });

    stubFetch(jsonResponse({ status: "FAILED" }));
    expect(await settleSumUpCheckout(db, config, "chk_9")).toEqual({
      type: "sumup.failed",
      releaseReservationId: "pub_9",
    });

    stubFetch(jsonResponse({ status: "EXPIRED" }));
    expect(await settleSumUpCheckout(db, config, "chk_9")).toEqual({
      type: "sumup.expired",
      releaseReservationId: "pub_9",
    });
  });

  it("settles a PAID checkout using the authoritative API response", async () => {
    pendingState.byHash = pendingRow();
    const fetchMock = stubFetch(
      jsonResponse({
        id: "chk_9",
        status: "PAID",
        amount: 24,
        currency: "GBP",
        transaction_code: "TX-1",
        transaction_id: "tx_id",
      }),
    );
    const result = await settleSumUpCheckout(db, config, "chk_9");
    expect(result).toEqual({
      type: "sumup.paid",
      settlePendingPaymentId: "chk_9",
      order: expect.objectContaining({
        providerSessionId: "chk_9",
        providerPaymentId: "TX-1",
      }),
    });
    const [url] = fetchMock.mock.calls[0] as [string];
    expect(url).toBe("https://api.sumup.com/v0.1/checkouts/chk_9");
  });

  it("rejects a PAID checkout whose amount or currency does not match", async () => {
    pendingState.byHash = pendingRow();
    stubFetch(jsonResponse({ status: "PAID", amount: 10, currency: "GBP" }));
    await expect(settleSumUpCheckout(db, config, "chk_9")).rejects.toThrow(
      "amount does not match",
    );

    stubFetch(jsonResponse({ status: "PAID", amount: 24, currency: "EUR" }));
    await expect(settleSumUpCheckout(db, config, "chk_9")).rejects.toThrow(
      "currency does not match",
    );
  });

  it("uses a custom apiBase without trailing slashes", async () => {
    pendingState.byHash = pendingRow();
    const fetchMock = stubFetch(
      jsonResponse({ status: "PAID", amount: 24, currency: "GBP" }),
    );
    await settleSumUpCheckout(
      db,
      { ...config, apiBase: "https://eu.sumup.test///" },
      "chk_9",
    );
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      "https://eu.sumup.test/v0.1/checkouts/chk_9",
    );
  });
});

describe("createSumUpProvider.verifyWebhook", () => {
  it("rejects non-JSON payloads", async () => {
    const provider = createSumUpProvider(captureDb().db, config);
    await expect(
      provider.verifyWebhook("not-json", new Headers()),
    ).rejects.toThrow("not JSON");
  });

  it("rejects a payload without a checkout id", async () => {
    const provider = createSumUpProvider(captureDb().db, config);
    await expect(
      provider.verifyWebhook(
        JSON.stringify({ event_type: "X" }),
        new Headers(),
      ),
    ).rejects.toThrow("missing checkout id");
  });

  it("ignores unrelated event types", async () => {
    const provider = createSumUpProvider(captureDb().db, config);
    expect(
      await provider.verifyWebhook(
        JSON.stringify({ event_type: "OTHER_EVENT", id: "chk_9" }),
        new Headers(),
      ),
    ).toEqual({ type: "OTHER_EVENT" });
  });

  it("delegates CHECKOUT_STATUS_CHANGED to settleSumUpCheckout", async () => {
    pendingState.byHash = pendingRow({ status: "settled" });
    const provider = createSumUpProvider(captureDb().db, config);
    const result = await provider.verifyWebhook(
      JSON.stringify({ event_type: "CHECKOUT_STATUS_CHANGED", id: "chk_9" }),
      new Headers(),
    );
    expect(result).toMatchObject({
      type: "sumup.paid",
      settlePendingPaymentId: "chk_9",
    });
  });
});
