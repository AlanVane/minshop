import type { D1Database } from "@cloudflare/workers-types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertExpectedPayPalCapture,
  capturePayPalOrder,
  createPayPalProvider,
  paypalAmountValue,
  paypalOrderIdFromEvent,
  retrievePayPalOrder,
  settlePayPalOrder,
} from "./paypal";
import { methodBlockedByTax } from "./index";
import type { StoreSettings } from "../settings/db";
import type { CreateCheckoutParams } from "./provider";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("paypalAmountValue", () => {
  it("formats USD with two decimals", () => {
    expect(paypalAmountValue(1995, "USD")).toBe("19.95");
    expect(paypalAmountValue(0, "usd")).toBe("0.00");
  });

  it("uses the currency scale for zero-decimal currencies", () => {
    expect(paypalAmountValue(1500, "JPY")).toBe("1500");
  });
});

describe("assertExpectedPayPalCapture", () => {
  it("accepts a matching completed capture", () => {
    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: "USD" },
        {
          id: "CAP-1",
          status: "COMPLETED",
          amount: { value: "42.95", currency_code: "USD" },
        },
      ),
    ).not.toThrow();
  });

  it("rejects amount, currency, or status mismatches", () => {
    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: "USD" },
        {
          id: "CAP-1",
          status: "COMPLETED",
          amount: { value: "42.94", currency_code: "USD" },
        },
      ),
    ).toThrow(/amount/);

    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: "USD" },
        {
          id: "CAP-1",
          status: "COMPLETED",
          amount: { value: "42.95", currency_code: "GBP" },
        },
      ),
    ).toThrow(/currency/);

    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 4295, currency: "USD" },
        {
          id: "CAP-1",
          status: "PENDING",
          amount: { value: "42.95", currency_code: "USD" },
        },
      ),
    ).toThrow(/PENDING/);
  });
});

describe("paypalOrderIdFromEvent", () => {
  it("reads the related order id from a capture event", () => {
    expect(
      paypalOrderIdFromEvent({
        event_type: "PAYMENT.CAPTURE.DENIED",
        resource: {
          id: "CAP-1",
          supplementary_data: { related_ids: { order_id: "ORDER-1" } },
        },
      }),
    ).toBe("ORDER-1");
  });

  it("falls back to the resource id for order events", () => {
    expect(
      paypalOrderIdFromEvent({
        event_type: "CHECKOUT.ORDER.VOIDED",
        resource: { id: "ORDER-2" },
      }),
    ).toBe("ORDER-2");
  });
});

interface DbCall {
  sql: string;
  args: unknown[];
}

function fakeDb(firstRow: unknown = null) {
  const calls: DbCall[] = [];
  const db = {
    prepare(sql: string) {
      return {
        bind(...args: unknown[]) {
          calls.push({ sql, args });
          return {
            async run() {
              return { meta: { changes: 1 } };
            },
            async first() {
              return firstRow;
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  return { db, calls };
}

function checkoutParams(): CreateCheckoutParams {
  return {
    lineItems: [
      { name: "Tee", amountCents: 1995, currency: "USD", quantity: 1 },
    ],
    successUrl: "https://shop.example/order/ord_x",
    cancelUrl: "https://shop.example/cart",
    metadata: { public_id: "ord_x", reservation_id: "ord_x" },
    orderItemsJson: "[]",
    selectedShipping: {
      label: "Tracked",
      amountCents: 500,
      weightGrams: 100,
      deliveryMethod: "shipping",
      address: {
        name: "Buyer",
        line1: "1 High St",
        line2: null,
        city: "London",
        state: null,
        postal: "SW1A 1AA",
        country: "GB",
      },
      email: "buyer@example.com",
    },
  };
}

describe("createPayPalProvider.createCheckout", () => {
  it("stores a pending row with a real expiry and the server-calculated total", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "token", expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "ORDER-1",
            links: [
              { rel: "payer-action", href: "https://paypal.example/approve" },
            ],
          }),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { db, calls } = fakeDb();
    const provider = createPayPalProvider(db, {
      clientId: "test-client-create",
      clientSecret: "secret",
      webhookId: "webhook",
      apiBase: "https://paypal.example",
    });

    const result = await provider.createCheckout(checkoutParams());
    expect(result.url).toBe("https://paypal.example/approve");

    const orderBody = String(fetchMock.mock.calls[1]?.[1]?.body ?? "");
    expect(orderBody).toContain('"value":"24.95"');
    expect(orderBody).toContain('"reference_id":"ord_x"');

    const pending = calls.find((call) =>
      call.sql.includes("INSERT INTO pending_payments"),
    );
    expect(pending).toBeTruthy();
    expect(pending!.args[2]).toBe("paypal");
    expect(pending!.args[6]).toBe("USD");
    const expiresAt = String(pending!.args[14] ?? "");
    expect(Number.isFinite(Date.parse(expiresAt))).toBe(true);
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());
  });
});

describe("createPayPalProvider.verifyWebhook", () => {
  it("returns the reservation release for an authoritative void event", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "token", expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ verification_status: "SUCCESS" }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { db } = fakeDb({
      public_id: "pp_1",
      payment_hash: "ORDER-1",
      status: "pending",
    });
    const provider = createPayPalProvider(db, {
      clientId: "test-client-webhook",
      clientSecret: "secret",
      webhookId: "webhook",
      apiBase: "https://paypal.example",
    });

    const result = await provider.verifyWebhook(
      JSON.stringify({
        event_type: "CHECKOUT.ORDER.VOIDED",
        resource: { id: "ORDER-1" },
      }),
      new Headers({
        "paypal-auth-algo": "SHA256",
        "paypal-cert-url": "https://paypal.example/cert",
        "paypal-transmission-id": "transmission",
        "paypal-transmission-sig": "sig",
        "paypal-transmission-time": "time",
      }),
    );

    expect(result).toEqual({
      type: "CHECKOUT.ORDER.VOIDED",
      releaseReservationId: "pp_1",
    });
  });
});

describe("methodBlockedByTax", () => {
  it("blocks PayPal only when automatic tax is on", () => {
    expect(
      methodBlockedByTax("paypal", { taxEnabled: true } as StoreSettings),
    ).toBe(true);
    expect(
      methodBlockedByTax("paypal", { taxEnabled: false } as StoreSettings),
    ).toBe(false);
  });
});

describe("settlePayPalOrder", () => {
  it("releases the reservation only from the provider VOIDED state", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "token", expires_in: 300 }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "ORDER-1", status: "VOIDED" }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { db } = fakeDb({
      public_id: "pp_1",
      payment_hash: "ORDER-1",
      status: "pending",
    });
    const result = await settlePayPalOrder(
      db,
      {
        clientId: "test-client-sweep",
        clientSecret: "secret",
        webhookId: "webhook",
        apiBase: "https://paypal.example",
      },
      "ORDER-1",
    );

    expect(result).toEqual({
      type: "paypal.voided",
      releaseReservationId: "pp_1",
    });
  });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const oauthResponse = () => json({ access_token: "tok", expires_in: 300 });

let configSeq = 0;
const cfg = (overrides: Record<string, unknown> = {}) => ({
  clientId: `id-${++configSeq}`,
  clientSecret: "secret",
  webhookId: "webhook",
  apiBase: "https://paypal.example",
  ...overrides,
});

const pending = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  public_id: "pp_1",
  payment_hash: "ORDER-1",
  backend: "paypal",
  bolt11: null,
  amount_sat: null,
  amount_total_cents: 4295,
  currency: "USD",
  email: "buyer@example.com",
  items: "[]",
  shipping_cents: 0,
  shipping_label: null,
  shipping_weight_grams: null,
  delivery_method: null,
  ship_address: null,
  reservation_id: "res_1",
  status: "pending",
  expires_at: null,
  created_at: "2026-12-16 00:00:00",
  ...overrides,
});

const capture = (overrides: Record<string, unknown> = {}) => ({
  id: "CAP-1",
  status: "COMPLETED",
  amount: { value: "42.95", currency_code: "USD" },
  ...overrides,
});

const signedHeaders = () =>
  new Headers({
    "paypal-auth-algo": "SHA256",
    "paypal-cert-url": "https://paypal.example/cert",
    "paypal-transmission-id": "transmission",
    "paypal-transmission-sig": "sig",
    "paypal-transmission-time": "time",
  });

describe("PayPal OAuth and HTTP error paths", () => {
  it("throws clear OAuth errors for non-2xx and missing access_token", async () => {
    let fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("nope", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = createPayPalProvider(fakeDb().db, cfg());
    await expect(provider.createCheckout(checkoutParams())).rejects.toThrow(
      "PayPal OAuth failed (500).",
    );

    fetchMock = vi.fn().mockResolvedValue(json({ expires_in: 300 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(retrievePayPalOrder(cfg(), "ORDER-1")).rejects.toThrow(
      "PayPal OAuth returned no access token.",
    );
  });

  it("truncates API error bodies to 500 chars and includes the path/status", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(new Response("e".repeat(600), { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(retrievePayPalOrder(cfg(), "ORDER 1")).rejects.toThrow(
      `PayPal /v2/checkout/orders/ORDER%201 failed (404): ${"e".repeat(500)}`,
    );
  });

  it("caches OAuth tokens per client/base and refreshes after expiry", async () => {
    const now = 1_000_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-1" }))
      .mockResolvedValueOnce(json({ id: "ORDER-2" }))
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-3" }));
    vi.stubGlobal("fetch", fetchMock);
    const config = cfg();

    await retrievePayPalOrder(config, "ORDER-1");
    await retrievePayPalOrder(config, "ORDER-2"); // cached token, no OAuth call
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("oauth2")),
    ).toHaveLength(1);

    // Advance past the 60s refresh margin.
    nowSpy.mockReturnValue(now + 300_000);
    await retrievePayPalOrder(config, "ORDER-3");
    expect(
      fetchMock.mock.calls.filter((c) => String(c[0]).includes("oauth2")),
    ).toHaveLength(2);
    nowSpy.mockRestore();
  });

  it("returns undefined for 204 responses and sends PayPal-Request-Id when idempotent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({ purchase_units: [{ payments: { captures: [capture()] } }] }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = createPayPalProvider(fakeDb().db, cfg());
    await expect(provider.refund!("ORDER-1")).resolves.toBeUndefined();

    const refundCall = fetchMock.mock.calls[2]!;
    expect(String(refundCall[0])).toBe(
      "https://paypal.example/v2/payments/captures/CAP-1/refund",
    );
    const init = refundCall[1] as RequestInit;
    expect((init.headers as Headers).get("PayPal-Request-Id")).toBe(
      "pp-refund-CAP-1",
    );
    expect(init.method).toBe("POST");
    expect(init.body).toBe("{}");
  });

  it("refund throws when the order carries no capture", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-1", purchase_units: [] }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = createPayPalProvider(fakeDb().db, cfg());
    await expect(provider.refund!("ORDER-1")).rejects.toThrow(/no capture/);
  });
});

describe("createCheckout edge cases", () => {
  it("rejects mixed currencies before calling PayPal", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const provider = createPayPalProvider(fakeDb().db, cfg());
    await expect(
      provider.createCheckout({
        ...checkoutParams(),
        lineItems: [
          { name: "A", amountCents: 100, currency: "USD", quantity: 1 },
          { name: "B", amountCents: 100, currency: "GBP", quantity: 1 },
        ],
      }),
    ).rejects.toThrow("PayPal checkout requires a single currency.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("accepts an approve link and rejects a response missing id or approval link", async () => {
    let fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          links: [{ rel: "approve", href: "https://paypal/approve" }],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const ok = await createPayPalProvider(fakeDb().db, cfg()).createCheckout(
      checkoutParams(),
    );
    expect(ok.url).toBe("https://paypal/approve");
    const orderInit = fetchMock.mock.calls[1]![1] as RequestInit;
    const body = JSON.parse(orderInit.body as string);
    expect(body.payment_source.paypal.experience_context.return_url).toContain(
      "/api/paypal/return?success=",
    );
    expect((orderInit.headers as Headers).get("PayPal-Request-Id")).toBe(
      "pp-order-ord_x",
    );

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-1", links: [] }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      createPayPalProvider(fakeDb().db, cfg()).createCheckout(checkoutParams()),
    ).rejects.toThrow("PayPal returned no approval link.");

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-2",
          links: [{ rel: "approve", href: "https://paypal/ok" }],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    // Missing lineItems currency falls back to USD.
    const noLines = await createPayPalProvider(
      fakeDb().db,
      cfg(),
    ).createCheckout({
      ...checkoutParams(),
      lineItems: [],
    });
    expect(noLines.url).toBe("https://paypal/ok");
  });
});

describe("capturePayPalOrder", () => {
  it("throws for unknown orders and settles already-settled rows without calling PayPal", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      capturePayPalOrder(fakeDb(null).db, cfg(), "ORDER-1"),
    ).rejects.toThrow("Unknown PayPal order.");

    const settled = await capturePayPalOrder(
      fakeDb(pending({ status: "settled" })).db,
      cfg(),
      "ORDER-1",
    );
    expect(settled).toMatchObject({
      type: "paypal.capture.completed",
      settlePendingPaymentId: "ORDER-1",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("captures an approved order and records the capture id as provider payment id", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          purchase_units: [
            { payments: { captures: [capture({ id: "CAP-9" })] } },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = await capturePayPalOrder(
      fakeDb(pending()).db,
      cfg(),
      "ORDER-1",
    );
    expect(result).toMatchObject({
      type: "paypal.capture.completed",
      settlePendingPaymentId: "ORDER-1",
      order: { providerPaymentId: "CAP-9" },
    });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(
      "https://paypal.example/v2/checkout/orders/ORDER-1/capture",
    );
    expect((init.headers as Headers).get("PayPal-Request-Id")).toBe(
      "pp-capture-ORDER-1",
    );
  });

  it("falls back to retrieving an already-captured order on 422", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        new Response("ORDER_ALREADY_CAPTURED", { status: 422 }),
      )
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          purchase_units: [
            { payments: { captures: [capture({ id: "CAP-2" })] } },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = await capturePayPalOrder(
      fakeDb(pending()).db,
      cfg(),
      "ORDER-1",
    );
    expect(result).toMatchObject({
      order: { providerPaymentId: "CAP-2" },
    });
    expect(String(fetchMock.mock.calls[2]![0])).toBe(
      "https://paypal.example/v2/checkout/orders/ORDER-1",
    );
  });

  it("rethrows non-recoverable capture errors and rejects missing captures/mismatches", async () => {
    let fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(new Response("server exploded", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      capturePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).rejects.toThrow(/server exploded/);

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-1" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      capturePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).rejects.toThrow("PayPal returned no capture.");

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          purchase_units: [
            {
              payments: {
                captures: [
                  capture({ amount: { value: "1.00", currency_code: "USD" } }),
                ],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      capturePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).rejects.toThrow(/amount does not match/);
  });
});

describe("settlePayPalOrder branches", () => {
  it("returns unknown/settled without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await settlePayPalOrder(fakeDb(null).db, cfg(), "ORDER-1")).toEqual({
      type: "paypal.unknown",
    });
    const settled = await settlePayPalOrder(
      fakeDb(pending({ status: "settled" })).db,
      cfg(),
      "ORDER-1",
    );
    expect(settled).toMatchObject({ type: "paypal.capture.completed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("settles completed captures and rejects mismatched ones", async () => {
    let fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          status: "COMPLETED",
          purchase_units: [{ payments: { captures: [capture()] } }],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    expect(
      await settlePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).toMatchObject({
      type: "paypal.capture.completed",
      order: { providerPaymentId: "CAP-1" },
    });

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          status: "COMPLETED",
          purchase_units: [
            { payments: { captures: [capture({ status: "PENDING" })] } },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    expect(
      await settlePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).toMatchObject({ type: "paypal.capture.pending" });

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          purchase_units: [
            {
              payments: {
                captures: [
                  capture({ amount: { value: "1.00", currency_code: "USD" } }),
                ],
              },
            },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      settlePayPalOrder(fakeDb(pending()).db, cfg(), "ORDER-1"),
    ).rejects.toThrow(/amount/);
  });

  it("maps declined/failed/pending/voided/expired/approved/unknown statuses", async () => {
    const orderResponse = async (
      body: unknown,
      pendingRow: unknown = pending(),
    ) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(oauthResponse())
        .mockResolvedValueOnce(json(body));
      vi.stubGlobal("fetch", fetchMock);
      return settlePayPalOrder(fakeDb(pendingRow).db, cfg(), "ORDER-1");
    };

    expect(
      await orderResponse({
        id: "ORDER-1",
        purchase_units: [
          { payments: { captures: [capture({ status: "DECLINED" })] } },
        ],
      }),
    ).toEqual({
      type: "paypal.capture.declined",
      releaseReservationId: "pp_1",
    });

    expect(
      await orderResponse({
        id: "ORDER-1",
        purchase_units: [
          { payments: { captures: [capture({ status: "FAILED" })] } },
        ],
      }),
    ).toEqual({ type: "paypal.capture.failed", releaseReservationId: "pp_1" });

    expect(
      await orderResponse({
        id: "ORDER-1",
        purchase_units: [
          { payments: { captures: [capture({ status: "PENDING" })] } },
        ],
      }),
    ).toEqual({ type: "paypal.capture.pending", pendingReservationId: "pp_1" });

    expect(await orderResponse({ id: "ORDER-1", status: "EXPIRED" })).toEqual({
      type: "paypal.expired",
      releaseReservationId: "pp_1",
    });

    expect(await orderResponse({ id: "ORDER-1", status: "CREATED" })).toEqual({
      type: "paypal.created",
    });

    expect(await orderResponse({ id: "ORDER-1" })).toEqual({
      type: "paypal.unknown",
    });
  });

  it("captures an APPROVED order via capturePayPalOrder", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ id: "ORDER-1", status: "APPROVED" }))
      .mockResolvedValueOnce(
        json({
          id: "ORDER-1",
          purchase_units: [
            { payments: { captures: [capture({ id: "CAP-3" })] } },
          ],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const result = await settlePayPalOrder(
      fakeDb(pending()).db,
      cfg(),
      "ORDER-1",
    );
    expect(result).toMatchObject({
      type: "paypal.capture.completed",
      order: { providerPaymentId: "CAP-3" },
    });
  });
});

describe("PayPal webhook edge cases", () => {
  const provider = (firstRow: unknown = pending(), config = cfg()) =>
    createPayPalProvider(fakeDb(firstRow).db, config);

  it("rejects missing signature headers and failed verification", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().verifyWebhook(
        JSON.stringify({ event_type: "x" }),
        new Headers(),
      ),
    ).rejects.toThrow("Missing PayPal signature headers.");
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "FAILURE" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().verifyWebhook(
        JSON.stringify({ event_type: "x" }),
        signedHeaders(),
      ),
    ).rejects.toThrow("Invalid PayPal webhook signature.");
    const verifyBody = JSON.parse(
      (fetchMock.mock.calls[1]![1] as RequestInit).body as string,
    );
    expect(verifyBody.webhook_id).toBe("webhook");
    expect(verifyBody.auth_algo).toBe("SHA256");
  });

  it("settles PAYMENT.CAPTURE.COMPLETED, including already-settled rows, and fails on mismatches", async () => {
    const event = {
      event_type: "PAYMENT.CAPTURE.COMPLETED",
      resource: {
        ...capture({ id: "CAP-7" }),
        supplementary_data: { related_ids: { order_id: "ORDER-1" } },
      },
    };
    let fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await provider().verifyWebhook(
      JSON.stringify(event),
      signedHeaders(),
    );
    expect(result).toMatchObject({
      type: "paypal.capture.completed",
      order: { providerPaymentId: "CAP-7" },
    });

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
    vi.stubGlobal("fetch", fetchMock);
    const replay = await provider(pending({ status: "settled" })).verifyWebhook(
      JSON.stringify(event),
      signedHeaders(),
    );
    expect(replay).toMatchObject({ type: "paypal.capture.completed" });

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(
      await provider(null).verifyWebhook(
        JSON.stringify(event),
        signedHeaders(),
      ),
    ).toEqual({
      type: "paypal.capture.unknown",
    });

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().verifyWebhook(
        JSON.stringify({
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          resource: {},
        }),
        signedHeaders(),
      ),
    ).rejects.toThrow("PayPal webhook is missing its order id.");

    fetchMock = vi
      .fn()
      .mockResolvedValueOnce(oauthResponse())
      .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      provider().verifyWebhook(
        JSON.stringify({
          event_type: "PAYMENT.CAPTURE.COMPLETED",
          resource: {
            id: "CAP-1",
            status: "COMPLETED",
            amount: { value: "1.00", currency_code: "USD" },
            supplementary_data: { related_ids: { order_id: "ORDER-1" } },
          },
        }),
        signedHeaders(),
      ),
    ).rejects.toThrow(/amount/);
  });

  it("handles failure events, pending captures, other events, and missing event types", async () => {
    const mockSuccess = () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(oauthResponse())
        .mockResolvedValueOnce(json({ verification_status: "SUCCESS" }));
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    };

    mockSuccess();
    expect(
      await provider().verifyWebhook(
        JSON.stringify({ event_type: "PAYMENT.CAPTURE.DENIED", resource: {} }),
        signedHeaders(),
      ),
    ).toEqual({ type: "PAYMENT.CAPTURE.DENIED" });

    mockSuccess();
    expect(
      await provider(null).verifyWebhook(
        JSON.stringify({
          event_type: "CHECKOUT.ORDER.EXPIRED",
          resource: { id: "ORDER-1" },
        }),
        signedHeaders(),
      ),
    ).toEqual({ type: "paypal.unknown" });

    mockSuccess();
    expect(
      await provider().verifyWebhook(
        JSON.stringify({
          event_type: "PAYMENT.CAPTURE.PENDING",
          resource: {
            id: "CAP-1",
            supplementary_data: { related_ids: { order_id: "ORDER-1" } },
          },
        }),
        signedHeaders(),
      ),
    ).toEqual({
      type: "PAYMENT.CAPTURE.PENDING",
      pendingReservationId: "pp_1",
    });

    mockSuccess();
    expect(
      await provider(null).verifyWebhook(
        JSON.stringify({
          event_type: "PAYMENT.CAPTURE.PENDING",
          resource: {
            id: "CAP-1",
            supplementary_data: { related_ids: { order_id: "ORDER-1" } },
          },
        }),
        signedHeaders(),
      ),
    ).toEqual({ type: "PAYMENT.CAPTURE.PENDING" });

    mockSuccess();
    expect(
      await provider().verifyWebhook(
        JSON.stringify({
          event_type: "PAYMENT.CAPTURE.PENDING",
          resource: {},
        }),
        signedHeaders(),
      ),
    ).toEqual({ type: "PAYMENT.CAPTURE.PENDING" });

    mockSuccess();
    expect(
      await provider().verifyWebhook(
        JSON.stringify({ event_type: "SOME.OTHER.EVENT" }),
        signedHeaders(),
      ),
    ).toEqual({ type: "SOME.OTHER.EVENT" });

    mockSuccess();
    expect(
      await provider().verifyWebhook(JSON.stringify({}), signedHeaders()),
    ).toEqual({
      type: "paypal.unknown",
    });
  });
});

describe("PayPal remaining branches", () => {
  it("uses the default API base, token-expiry fallback, and checkout defaults", async () => {
    const { db, calls } = fakeDb();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ access_token: "tok" }))
      .mockResolvedValueOnce(
        json({
          id: "ORDER-D",
          links: [{ rel: "approve", href: "https://paypal/approve" }],
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const provider = createPayPalProvider(db, {
      clientId: "test-default-base",
      clientSecret: "s",
      webhookId: "w",
    });
    const result = await provider.createCheckout({
      lineItems: [],
      successUrl: "https://shop.example/order/x",
      cancelUrl: "https://shop.example/cart",
    });
    expect(result.url).toBe("https://paypal/approve");
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "https://api-m.paypal.com/v1/oauth2/token",
    );
    const insert = calls.find((call) =>
      call.sql.includes("INSERT INTO pending_payments"),
    );
    expect(insert!.args[6]).toBe("USD");
    expect(insert!.args[7]).toBeNull();
    expect(insert!.args[8]).toBeNull();
    expect(insert!.args[9]).toBe(0);
    expect(insert!.args[10]).toBeNull();
    expect(insert!.args[11]).toBeNull();
    expect(insert!.args[12]).toBeNull();
    expect(insert!.args[13]).toBeNull();
    expect(insert!.args[15]).toBeNull();
  });

  it("rethrows non-Error capture failures and rejects COMPLETED orders without a capture", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(oauthResponse())
        .mockRejectedValueOnce("boom"),
    );
    await expect(
      capturePayPalOrder(
        fakeDb(pending()).db,
        cfg({
          clientId: "test-non-error",
          apiBase: "https://paypal-nonerror.example",
        }),
        "ORDER-1",
      ),
    ).rejects.toBe("boom");

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(oauthResponse())
        .mockResolvedValueOnce(
          json({ status: "COMPLETED", purchase_units: [] }),
        ),
    );
    await expect(
      settlePayPalOrder(
        fakeDb(pending()).db,
        cfg({
          clientId: "test-completed-missing",
          apiBase: "https://paypal-completed.example",
        }),
        "ORDER-1",
      ),
    ).rejects.toThrow(/no capture/);
  });
});

describe("PayPal helper edge cases", () => {
  it("paypalOrderIdFromEvent returns undefined without a resource", () => {
    expect(paypalOrderIdFromEvent({})).toBeUndefined();
    expect(paypalOrderIdFromEvent({ resource: {} })).toBeUndefined();
  });

  it("assertExpectedPayPalCapture rejects non-numeric amounts", () => {
    expect(() =>
      assertExpectedPayPalCapture(
        { amount_total_cents: 100, currency: "USD" },
        capture({ amount: { value: "abc", currency_code: "USD" } }),
      ),
    ).toThrow(/amount/);
  });
});
