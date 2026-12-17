import { describe, expect, it, vi } from "vitest";
import type { D1Database } from "@cloudflare/workers-types";
import type Stripe from "stripe";

const stripeState = vi.hoisted(() => ({
  created: [] as unknown[],
  sessionsCreate: vi.fn(),
  sessionsRetrieve: vi.fn(),
  sessionsList: vi.fn(),
  constructEventAsync: vi.fn(),
  refundsCreate: vi.fn(),
  chargesRetrieve: vi.fn(),
  shippingRatesRetrieve: vi.fn(),
}));

vi.mock("stripe", () => {
  class FakeStripe {
    static createFetchHttpClient = vi.fn(() => ({}));
    checkout = {
      sessions: {
        create: stripeState.sessionsCreate,
        retrieve: stripeState.sessionsRetrieve,
        list: stripeState.sessionsList,
      },
    };
    webhooks = { constructEventAsync: stripeState.constructEventAsync };
    refunds = { create: stripeState.refundsCreate };
    charges = { retrieve: stripeState.chargesRetrieve };
    shippingRates = { retrieve: stripeState.shippingRatesRetrieve };
    constructor(...args: unknown[]) {
      stripeState.created.push(args);
    }
  }
  return { default: FakeStripe };
});

import {
  buildStripePaidResult,
  inspectStripeSession,
  createStripeProvider,
  recordStripePending,
  isStripeRefundStateEvent,
  stripeRefundIdempotencyKey,
  stripeRefundResult,
  stripeRefundSync,
  type StripeCheckoutClient,
} from "./stripe";

/** Capture the values createPendingPayment binds, in column order. */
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

/** A client whose only live method is retrieve; no SDK or network involved. */
function fakeClient(session: Stripe.Checkout.Session) {
  const retrieve = vi.fn(async (_sessionId: string) => session);
  const client = {
    checkout: { sessions: { retrieve } },
    shippingRates: { retrieve: vi.fn() },
  } as unknown as StripeCheckoutClient;
  return { client, retrieve };
}

describe("recordStripePending", () => {
  it("writes a pending row keyed by the session id with backend 'stripe'", async () => {
    const { db, binds } = captureDb();
    const session = {
      id: "cs_test_123",
      amount_total: 4321,
      currency: "gbp",
      expires_at: 1_800_000_000,
    } as unknown as Stripe.Checkout.Session;

    await recordStripePending(db, session, {
      lineItems: [
        { name: "Thing", amountCents: 4321, currency: "gbp", quantity: 1 },
      ],
      successUrl: "https://shop.test/order/ok",
      cancelUrl: "https://shop.test/cart",
      orderItemsJson: '[{"id":"p1","q":1,"n":"Thing","p":4321}]',
      customerEmail: "buyer@example.test",
      metadata: { public_id: "ord_abc", reservation_id: "res_1" },
    });

    expect(binds).toHaveLength(1);
    const row = binds[0];
    // createPendingPayment column order:
    // publicId, paymentHash, backend, bolt11, amountSat, amountTotalCents,
    // currency, email, items, shippingCents, ..., expiresAt, reservationId
    expect(row[0]).toBe("ord_abc");
    expect(row[1]).toBe("cs_test_123");
    expect(row[2]).toBe("stripe");
    expect(row[3]).toBeNull();
    expect(row[4]).toBeNull();
    expect(row[5]).toBe(4321);
    expect(row[6]).toBe("gbp");
    expect(row[7]).toBe("buyer@example.test");
    expect(row[8]).toBe('[{"id":"p1","q":1,"n":"Thing","p":4321}]');
    expect(row[9]).toBe(0);
    expect(row[14]).toBe(new Date((1_800_000_000 + 300) * 1000).toISOString());
    expect(row[15]).toBe("res_1");
  });

  it("derives total, currency, email, and ids when session fields are absent", async () => {
    const { db, binds } = captureDb();
    const session = {
      id: "cs_min",
      expires_at: 1_800_000_000,
    } as unknown as Stripe.Checkout.Session;
    await recordStripePending(db, session, {
      lineItems: [
        { name: "Tea", amountCents: 300, currency: "eur", quantity: 2 },
      ],
      successUrl: "https://shop.test/ok",
      cancelUrl: "https://shop.test/cancel",
    });
    const first = binds[0]!;
    expect(first[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(first[5]).toBe(600);
    expect(first[6]).toBe("eur");
    expect(first[7]).toBeNull();
    expect(first[8]).toBeNull();
    expect(first[15]).toBeNull();

    await recordStripePending(db, session, {
      lineItems: [
        { name: "Tea", amountCents: 300, currency: "eur", quantity: 1 },
      ],
      successUrl: "https://shop.test/ok",
      cancelUrl: "https://shop.test/cancel",
      selectedShipping: {
        amountCents: 75,
        label: "Post",
        address: {},
      } as never,
      metadata: { public_id: "ord_x", reservation_id: null as never },
    });
    expect(binds[1]![5]).toBe(375);
  });

  it("falls back to usd when neither the session nor any line has a currency", async () => {
    const { db, binds } = captureDb();
    const session = {
      id: "cs_empty",
      expires_at: 1_800_000_000,
    } as unknown as Stripe.Checkout.Session;
    await recordStripePending(db, session, {
      lineItems: [],
      successUrl: "https://shop.test/ok",
      cancelUrl: "https://shop.test/cancel",
    });
    expect(binds[0]![5]).toBe(0);
    expect(binds[0]![6]).toBe("usd");
  });
});

describe("inspectStripeSession", () => {
  const pending = { reservation_id: "res_1", public_id: "ord_1" };

  it("settles a paid session with the session id", async () => {
    const session = {
      id: "cs_paid",
      payment_status: "paid",
      status: "complete",
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    const result = await inspectStripeSession(client, "cs_paid", pending);

    expect(result?.order?.providerSessionId).toBe("cs_paid");
    expect(result?.settlePendingPaymentId).toBe("cs_paid");
    expect(retrieve).toHaveBeenCalledWith("cs_paid");
  });

  it("settles a no_payment_required session with the session id", async () => {
    const session = {
      id: "cs_free",
      payment_status: "no_payment_required",
      status: "complete",
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    const result = await inspectStripeSession(client, "cs_free", pending);

    expect(result?.order?.providerSessionId).toBe("cs_free");
    expect(result?.settlePendingPaymentId).toBe("cs_free");
    expect(retrieve).toHaveBeenCalledWith("cs_free");
  });

  it("releases an expired session reservation, falling back to the public id", async () => {
    const session = {
      id: "cs_expired",
      payment_status: "unpaid",
      status: "expired",
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    expect(
      await inspectStripeSession(client, "cs_expired", {
        reservation_id: "res_1",
        public_id: "ord_1",
      }),
    ).toEqual({
      type: "checkout.session.expired",
      releaseReservationId: "res_1",
    });
    expect(
      await inspectStripeSession(client, "cs_expired", {
        reservation_id: null,
        public_id: "ord_1",
      }),
    ).toEqual({
      type: "checkout.session.expired",
      releaseReservationId: "ord_1",
    });
    expect(retrieve).toHaveBeenCalledWith("cs_expired");
  });

  it("leaves an open, unpaid session pending", async () => {
    const session = {
      id: "cs_open",
      payment_status: "unpaid",
      status: "open",
    } as unknown as Stripe.Checkout.Session;
    const { client, retrieve } = fakeClient(session);

    expect(await inspectStripeSession(client, "cs_open", pending)).toBeNull();
    expect(retrieve).toHaveBeenCalledWith("cs_open");
  });

  it("releases a complete async session whose PaymentIntent failed", async () => {
    const session = {
      id: "cs_async_failed",
      payment_status: "unpaid",
      status: "complete",
      amount_total: 1000,
      currency: "usd",
      payment_intent: {
        id: "pi_failed",
        status: "requires_payment_method",
        amount: 1000,
        currency: "usd",
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    expect(
      await inspectStripeSession(client, "cs_async_failed", pending),
    ).toEqual({
      type: "checkout.session.async_payment_failed",
      releaseReservationId: "res_1",
    });
  });

  it("settles a complete async session whose PaymentIntent succeeded", async () => {
    const session = {
      id: "cs_async_paid",
      payment_status: "unpaid",
      status: "complete",
      amount_total: 1000,
      currency: "usd",
      payment_intent: {
        id: "pi_paid",
        status: "succeeded",
        amount: 1000,
        currency: "usd",
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    const result = await inspectStripeSession(client, "cs_async_paid", pending);
    expect(result?.order?.providerSessionId).toBe("cs_async_paid");
    expect(result?.settlePendingPaymentId).toBe("cs_async_paid");
  });

  it("keeps a complete async session while the PaymentIntent is processing", async () => {
    const session = {
      id: "cs_async_processing",
      payment_status: "unpaid",
      status: "complete",
      amount_total: 1000,
      currency: "usd",
      payment_intent: {
        id: "pi_processing",
        status: "processing",
        amount: 1000,
        currency: "usd",
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);

    expect(
      await inspectStripeSession(client, "cs_async_processing", pending),
    ).toBeNull();
  });

  it("keeps a complete async session with no expanded PaymentIntent", async () => {
    const session = {
      id: "cs_no_intent",
      payment_status: "unpaid",
      status: "complete",
      payment_intent: null,
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);
    expect(
      await inspectStripeSession(client, "cs_no_intent", pending),
    ).toBeNull();

    const stringIntent = {
      ...session,
      payment_intent: "pi_string",
    } as unknown as Stripe.Checkout.Session;
    const stringClient = fakeClient(stringIntent);
    expect(
      await inspectStripeSession(stringClient.client, "cs_no_intent", pending),
    ).toBeNull();
  });

  it("releases a canceled async session using the public id when there is no reservation id", async () => {
    const session = {
      id: "cs_canceled",
      payment_status: "unpaid",
      status: "complete",
      amount_total: 1000,
      currency: "usd",
      payment_intent: {
        id: "pi_canceled",
        status: "canceled",
        amount: 1000,
        currency: "usd",
      },
    } as unknown as Stripe.Checkout.Session;
    const { client } = fakeClient(session);
    expect(
      await inspectStripeSession(client, "cs_canceled", {
        reservation_id: null,
        public_id: "ord_fallback",
      }),
    ).toEqual({
      type: "checkout.session.async_payment_failed",
      releaseReservationId: "ord_fallback",
    });
  });
});

describe("stripeRefundSync", () => {
  const paidCharge = {
    id: "ch_paid",
    payment_intent: "pi_paid",
    amount_refunded: 2000,
    currency: "usd",
  } as unknown as Stripe.Charge;

  it("maps a paid charge to an absolute sync, monotonic by default", () => {
    const sync = stripeRefundSync("ev_paid", paidCharge, false);

    expect(sync).toEqual({
      eventId: "ev_paid",
      providerPaymentId: "pi_paid",
      providerChargeId: "ch_paid",
      cumulativeRefundedCents: 2000,
      currency: "usd",
    });
    // charge.refunded must never ask for a decrease.
    expect(sync && Object.hasOwn(sync, "allowDecrease")).toBe(false);
  });

  it("carries allowDecrease only when the event is a refund-state change", () => {
    const sync = stripeRefundSync("ev_state", paidCharge, true);

    expect(sync?.allowDecrease).toBe(true);
    expect(sync?.cumulativeRefundedCents).toBe(2000);
  });

  it("resolves an expanded payment_intent", () => {
    const sync = stripeRefundSync(
      "ev_expanded",
      {
        ...paidCharge,
        payment_intent: { id: "pi_expanded" },
      } as unknown as Stripe.Charge,
      true,
    );

    expect(sync?.providerPaymentId).toBe("pi_expanded");
  });

  it("returns null for a charge with no payment intent", () => {
    expect(
      stripeRefundSync(
        "ev_orphan",
        { ...paidCharge, payment_intent: null } as unknown as Stripe.Charge,
        true,
      ),
    ).toBeNull();
  });

  it("defaults missing refunded amount and currency", () => {
    expect(
      stripeRefundSync(
        "ev_sparse",
        {
          id: "ch_sparse",
          payment_intent: "pi_sparse",
        } as unknown as Stripe.Charge,
        false,
      ),
    ).toEqual({
      eventId: "ev_sparse",
      providerPaymentId: "pi_sparse",
      providerChargeId: "ch_sparse",
      cumulativeRefundedCents: 0,
      currency: null,
    });
  });
});

describe("isStripeRefundStateEvent", () => {
  it("accepts every event that may lower the provider total", () => {
    expect(isStripeRefundStateEvent("charge.refund.updated")).toBe(true);
    expect(isStripeRefundStateEvent("refund.updated")).toBe(true);
    expect(isStripeRefundStateEvent("refund.failed")).toBe(true);
  });

  it("keeps creation events monotonic", () => {
    expect(isStripeRefundStateEvent("charge.refunded")).toBe(false);
    expect(isStripeRefundStateEvent("checkout.session.completed")).toBe(false);
  });
});

describe("stripeRefundIdempotencyKey", () => {
  it("scopes a refund to its checkout session", () => {
    expect(stripeRefundIdempotencyKey("cs_test_123")).toBe(
      "refund-cs_test_123",
    );
  });
});

describe("stripeRefundResult", () => {
  it("keeps a pending refund out of the succeeded path", () => {
    expect(stripeRefundResult({ id: "re_1", status: "pending" })).toEqual({
      id: "re_1",
      status: "pending",
      providerStatus: "pending",
    });
    expect(
      stripeRefundResult({ id: "re_2", status: "requires_action" }).status,
    ).toBe("pending");
  });

  it("treats failed and canceled as failures, succeeded as success", () => {
    expect(stripeRefundResult({ id: "re_3", status: "failed" }).status).toBe(
      "failed",
    );
    expect(stripeRefundResult({ id: "re_4", status: "canceled" }).status).toBe(
      "failed",
    );
    expect(stripeRefundResult({ id: "re_5", status: "succeeded" }).status).toBe(
      "succeeded",
    );
  });

  it("omits providerStatus when Stripe did not send one", () => {
    expect(stripeRefundResult({ id: "re_6" })).toEqual({
      id: "re_6",
      status: "pending",
      providerStatus: undefined,
    });
  });
});

describe("buildStripePaidResult", () => {
  const clientWithRate = (rate?: unknown) =>
    ({
      checkout: { sessions: { retrieve: vi.fn() } },
      shippingRates: {
        retrieve: rate === undefined ? vi.fn() : vi.fn(async () => rate),
      },
    }) as unknown as StripeCheckoutClient;

  const session = (over: Record<string, unknown> = {}) =>
    ({
      id: "cs_paid",
      amount_total: 2500,
      currency: "gbp",
      ...over,
    }) as unknown as Stripe.Checkout.Session;

  it("parses metadata items and ignores a missing shipping rate", async () => {
    const result = await buildStripePaidResult(
      clientWithRate(),
      session({
        metadata: {
          public_id: "ord_1",
          items: JSON.stringify([{ id: 1, q: 2, n: "Tee", p: 1250 }]),
        },
        shipping_cost: {},
      }),
      "stripe.paid",
    );
    expect(result.order?.items).toEqual([
      {
        productId: 1,
        variantId: null,
        name: "Tee",
        priceCents: 1250,
        quantity: 2,
      },
    ]);
    expect(result.order?.shippingLabel).toBeNull();
    expect(result.order?.deliveryMethod).toBeNull();
  });

  it("records a snapshot issue when metadata items cannot be parsed", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await buildStripePaidResult(
        clientWithRate(),
        session({
          metadata: { items: "not-json" },
        }),
        "stripe.paid",
      );
      expect(result.order?.items).toBeUndefined();
      expect(result.order?.snapshotIssue).toEqual({
        source: "stripe",
        reference: "cs_paid",
        raw: "not-json",
      });
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('"checkout_snapshot_parse_failed"'),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("reads an expanded shipping rate object and its missing label", async () => {
    const full = await buildStripePaidResult(
      clientWithRate(),
      session({
        shipping_cost: {
          shipping_rate: {
            display_name: "Courier",
            metadata: { delivery: "shipping" },
          },
        },
      }),
      "stripe.paid",
    );
    expect(full.order?.shippingLabel).toBe("Courier");
    expect(full.order?.deliveryMethod).toBe("shipping");

    const sparse = await buildStripePaidResult(
      clientWithRate(),
      session({
        shipping_cost: {
          shipping_rate: { metadata: {} },
        },
      }),
      "stripe.paid",
    );
    expect(sparse.order?.shippingLabel).toBeNull();
    expect(sparse.order?.deliveryMethod).toBe("unknown");
  });

  it("reads a retrieved rate without a display name", async () => {
    const result = await buildStripePaidResult(
      clientWithRate({ metadata: { delivery: "pickup" } }),
      session({
        shipping_cost: { shipping_rate: "shr_1" },
      }),
      "stripe.paid",
    );
    expect(result.order?.shippingLabel).toBeNull();
    expect(result.order?.deliveryMethod).toBe("pickup");
  });

  it("maps both collected_information and legacy shipping_details addresses", async () => {
    const full = await buildStripePaidResult(
      clientWithRate(),
      session({
        collected_information: {
          shipping_details: {
            name: "Buyer",
            address: {
              line1: "1 Test St",
              line2: "Flat 2",
              city: "London",
              state: "LDN",
              postal_code: "N1",
              country: "GB",
            },
          },
        },
      }),
      "stripe.paid",
    );
    expect(full.order?.shippingAddress).toEqual({
      name: "Buyer",
      line1: "1 Test St",
      line2: "Flat 2",
      city: "London",
      state: "LDN",
      postal: "N1",
      country: "GB",
    });

    const sparse = await buildStripePaidResult(
      clientWithRate(),
      session({
        shipping_details: { address: {} },
      }),
      "stripe.paid",
    );
    expect(sparse.order?.shippingAddress).toEqual({
      name: null,
      line1: null,
      line2: null,
      city: null,
      state: null,
      postal: null,
      country: null,
    });
  });
});

function failingDb(): D1Database {
  return {
    prepare() {
      return {
        bind() {
          return this;
        },
        async run() {
          throw new Error("D1 write failed");
        },
      };
    },
  } as unknown as D1Database;
}

const checkoutParams = (overrides: Record<string, unknown> = {}) =>
  ({
    lineItems: [
      {
        name: "Tee",
        amountCents: 1000,
        currency: "gbp",
        quantity: 2,
        imageUrl: "https://shop.test/img.png",
      },
    ],
    successUrl: "https://shop.test/ok",
    cancelUrl: "https://shop.test/cancel",
    metadata: { public_id: "pub_1", reservation_id: "res_1" },
    orderItemsJson: "[]",
    customerEmail: "buyer@example.com",
    ...overrides,
  }) as never as Parameters<
    ReturnType<typeof createStripeProvider>["createCheckout"]
  >[0];

describe("createStripeProvider.createCheckout", () => {
  it("creates a hosted session with line items, tax, shipping, and pending row", async () => {
    stripeState.sessionsCreate.mockReset();
    stripeState.sessionsCreate.mockResolvedValue({
      id: "cs_1",
      url: "https://checkout.stripe.test/1",
      amount_total: 2500,
      currency: "gbp",
      expires_at: 1_800_000_000,
    });
    const { db, binds } = captureDb();
    const provider = createStripeProvider(db, "sk_test", "whsec");

    const result = await provider.createCheckout(
      checkoutParams({
        allowPromotionCodes: true,
        automaticTax: true,
        shipping: {
          addressCountries: ["GB", "CU"],
          options: [
            { label: "Standard", amountCents: 400 },
            { label: "Pickup", amountCents: 0, pickup: true },
          ],
          shipmentWeightGrams: 350,
        },
      }),
    );

    expect(result).toEqual({ url: "https://checkout.stripe.test/1" });
    const arg = stripeState.sessionsCreate.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(arg.mode).toBe("payment");
    expect(arg.success_url).toBe("https://shop.test/ok");
    expect(arg.cancel_url).toBe("https://shop.test/cancel");
    expect(arg.allow_promotion_codes).toBe(true);
    expect(arg.automatic_tax).toEqual({ enabled: true });
    expect(arg.line_items).toEqual([
      {
        price_data: {
          currency: "gbp",
          unit_amount: 1000,
          tax_behavior: "exclusive",
          product_data: {
            name: "Tee",
            images: ["https://shop.test/img.png"],
          },
        },
        quantity: 2,
      },
    ]);
    expect(arg.metadata).toEqual({
      public_id: "pub_1",
      reservation_id: "res_1",
      shipping_weight_grams: "350",
    });
    expect(arg.shipping_address_collection).toEqual({
      allowed_countries: ["GB"],
    });
    const options = arg.shipping_options as Array<{
      shipping_rate_data: Record<string, unknown>;
    }>;
    expect(options[0]!.shipping_rate_data).toMatchObject({
      display_name: "Standard",
      fixed_amount: { amount: 400, currency: "gbp" },
      metadata: { delivery: "shipping" },
      tax_behavior: "exclusive",
    });
    expect(options[1]!.shipping_rate_data).toMatchObject({
      display_name: "Pickup",
      metadata: { delivery: "pickup" },
    });
    // recordStripePending wrote one pending row keyed by the session id.
    expect(binds).toHaveLength(1);
    expect(binds[0]![0]).toBe("pub_1");
    expect(binds[0]![1]).toBe("cs_1");
    expect(binds[0]![2]).toBe("stripe");
  });

  it("omits tax and shipping fields when the caller did not ask for them", async () => {
    stripeState.sessionsCreate.mockReset();
    stripeState.sessionsCreate.mockResolvedValue({
      id: "cs_2",
      url: "https://checkout.stripe.test/2",
      amount_total: 2000,
      currency: "gbp",
      expires_at: 1_800_000_000,
    });
    const { db } = captureDb();
    const provider = createStripeProvider(db, "sk_test", "whsec");

    await provider.createCheckout(
      checkoutParams({ metadata: undefined, orderItemsJson: undefined }),
    );

    const arg = stripeState.sessionsCreate.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(arg.automatic_tax).toBeUndefined();
    expect(arg.allow_promotion_codes).toBeUndefined();
    expect(arg.shipping_address_collection).toBeUndefined();
    expect(arg.shipping_options).toBeUndefined();
    expect(arg.metadata).toBeUndefined();
    expect(
      (arg.line_items as Array<{ price_data: Record<string, unknown> }>)[0]!
        .price_data.tax_behavior,
    ).toBeUndefined();
  });

  it("throws when Stripe returns a session with no URL, without writing a pending row", async () => {
    stripeState.sessionsCreate.mockReset();
    stripeState.sessionsCreate.mockResolvedValue({
      id: "cs_3",
      url: null,
      amount_total: 2000,
      currency: "gbp",
      expires_at: 1_800_000_000,
    });
    const { db, binds } = captureDb();
    const provider = createStripeProvider(db, "sk_test", "whsec");

    await expect(provider.createCheckout(checkoutParams())).rejects.toThrow(
      "Stripe did not return a checkout URL",
    );
    expect(binds).toEqual([]);
  });

  it("propagates a pending-row write failure", async () => {
    stripeState.sessionsCreate.mockReset();
    stripeState.sessionsCreate.mockResolvedValue({
      id: "cs_4",
      url: "https://checkout.stripe.test/4",
      amount_total: 2000,
      currency: "gbp",
      expires_at: 1_800_000_000,
    });
    const provider = createStripeProvider(failingDb(), "sk_test", "whsec");

    await expect(provider.createCheckout(checkoutParams())).rejects.toThrow(
      "D1 write failed",
    );
  });

  it("still sends weight-only metadata without caller metadata and defaults shipping currency", async () => {
    stripeState.sessionsCreate.mockReset();
    stripeState.sessionsCreate.mockResolvedValue({
      id: "cs_5",
      url: "https://checkout.stripe.test/5",
      amount_total: 0,
      currency: "gbp",
      expires_at: 1_800_000_000,
    });
    const provider = createStripeProvider(captureDb().db, "sk_test", "whsec");
    await provider.createCheckout(
      checkoutParams({
        lineItems: [],
        metadata: undefined,
        shipping: {
          addressCountries: ["GB"],
          options: [{ label: "Post", amountCents: 0 }],
          shipmentWeightGrams: 100,
        },
      }),
    );
    const arg = stripeState.sessionsCreate.mock.calls[0]![0] as Record<
      string,
      unknown
    >;
    expect(arg.metadata).toEqual({ shipping_weight_grams: "100" });
    const options = arg.shipping_options as Array<{
      shipping_rate_data: { fixed_amount: { currency: string } };
    }>;
    expect(options[0]!.shipping_rate_data.fixed_amount.currency).toBe("usd");
  });
});

function signedHeaders() {
  const headers = new Headers();
  headers.set("stripe-signature", "t=1,v1=sig");
  return headers;
}

describe("createStripeProvider.verifyWebhook", () => {
  const provider = () => createStripeProvider(captureDb().db, "sk", "whsec");

  it("rejects a request without a stripe-signature header", async () => {
    stripeState.constructEventAsync.mockReset();
    await expect(provider().verifyWebhook("{}", new Headers())).rejects.toThrow(
      "Missing stripe-signature header",
    );
  });

  it("rejects a payload whose signature fails verification", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockRejectedValue(
      new Error("Invalid signature"),
    );
    await expect(
      provider().verifyWebhook("{}", signedHeaders()),
    ).rejects.toThrow("Invalid signature");
  });

  it("releases the reservation on expired and async-failed sessions", async () => {
    for (const type of [
      "checkout.session.expired",
      "checkout.session.async_payment_failed",
    ]) {
      stripeState.constructEventAsync.mockReset();
      stripeState.constructEventAsync.mockResolvedValue({
        type,
        id: "ev_1",
        data: { object: { metadata: { reservation_id: "res_1" } } },
      });
      expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
        type,
        releaseReservationId: "res_1",
      });
    }
  });

  it("keeps an unpaid completed session pending instead of settling", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "checkout.session.completed",
      id: "ev_2",
      data: {
        object: {
          payment_status: "unpaid",
          metadata: { reservation_id: "res_2" },
        },
      },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "checkout.session.completed",
      pendingReservationId: "res_2",
    });

    stripeState.constructEventAsync.mockResolvedValue({
      type: "checkout.session.completed",
      id: "ev_2",
      data: { object: { payment_status: "unpaid", metadata: {} } },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "checkout.session.completed",
      pendingReservationId: undefined,
    });
  });

  it("releases expired sessions without a reservation id", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "checkout.session.expired",
      id: "ev_exp",
      data: { object: {} },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "checkout.session.expired",
      releaseReservationId: undefined,
    });
  });

  it("settles a paid session and reads the chosen shipping rate", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "checkout.session.completed",
      id: "ev_3",
      data: {
        object: {
          id: "cs_paid",
          payment_status: "paid",
          amount_total: 2500,
          currency: "gbp",
          metadata: { public_id: "pub_1", shipping_weight_grams: "350" },
          customer_details: { email: "buyer@example.com" },
          payment_intent: "pi_1",
          shipping_cost: { amount_total: 400, shipping_rate: "shr_1" },
        },
      },
    });
    stripeState.shippingRatesRetrieve.mockReset();
    stripeState.shippingRatesRetrieve.mockResolvedValue({
      display_name: "Pickup",
      metadata: { delivery: "pickup" },
    });

    const result = await provider().verifyWebhook("{}", signedHeaders());
    expect(result.type).toBe("checkout.session.completed");
    expect(result.settlePendingPaymentId).toBe("cs_paid");
    expect(result.order).toMatchObject({
      providerSessionId: "cs_paid",
      providerPaymentId: "pi_1",
      publicId: "pub_1",
      email: "buyer@example.com",
      amountTotalCents: 2500,
      shippingCents: 400,
      shippingLabel: "Pickup",
      shippingWeightGrams: 350,
      deliveryMethod: "pickup",
    });
    expect(result.order?.items).toBeUndefined();
  });

  it("records an unknown delivery mode when the rate lookup fails", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "checkout.session.completed",
      id: "ev_4",
      data: {
        object: {
          id: "cs_paid",
          payment_status: "no_payment_required",
          amount_total: 0,
          currency: "gbp",
          shipping_cost: { amount_total: 0, shipping_rate: "shr_missing" },
        },
      },
    });
    stripeState.shippingRatesRetrieve.mockReset();
    stripeState.shippingRatesRetrieve.mockRejectedValue(new Error("404"));

    const result = await provider().verifyWebhook("{}", signedHeaders());
    expect(result.order?.deliveryMethod).toBe("unknown");
    expect(result.order?.shippingLabel).toBeNull();
  });

  it("re-reads the charge on refund-state events and allows a decrease", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "refund.failed",
      id: "ev_5",
      data: {
        object: { charge: "ch_1", payment_intent: "pi_1" },
      },
    });
    stripeState.chargesRetrieve.mockReset();
    stripeState.chargesRetrieve.mockResolvedValue({
      id: "ch_1",
      payment_intent: "pi_1",
      amount_refunded: 500,
      currency: "gbp",
    });

    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "refund.failed",
      refundSync: {
        eventId: "ev_5",
        providerPaymentId: "pi_1",
        providerChargeId: "ch_1",
        cumulativeRefundedCents: 500,
        currency: "gbp",
        allowDecrease: true,
      },
    });
  });

  it("maps charge.refunded to a monotonic refund sync", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "charge.refunded",
      id: "ev_6",
      data: {
        object: {
          id: "ch_2",
          payment_intent: "pi_2",
          amount_refunded: 1200,
          currency: "gbp",
        },
      },
    });

    const result = await provider().verifyWebhook("{}", signedHeaders());
    expect(result.refundSync).toEqual({
      eventId: "ev_6",
      providerPaymentId: "pi_2",
      providerChargeId: "ch_2",
      cumulativeRefundedCents: 1200,
      currency: "gbp",
    });
    expect(Object.hasOwn(result.refundSync!, "allowDecrease")).toBe(false);
  });

  it("returns the event type for unrelated events", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "customer.created",
      id: "ev_7",
      data: { object: {} },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "customer.created",
    });
  });

  it("ignores refund events with no charge id or no payment intent correlation", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "refund.failed",
      id: "ev_no_charge",
      data: { object: { charge: null } },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "refund.failed",
    });

    stripeState.constructEventAsync.mockResolvedValue({
      type: "refund.failed",
      id: "ev_expanded_charge",
      data: { object: { charge: { id: "ch_obj" }, payment_intent: "pi_ref" } },
    });
    stripeState.chargesRetrieve.mockReset();
    stripeState.chargesRetrieve.mockResolvedValue({
      id: "ch_obj",
      payment_intent: null,
      amount_refunded: 100,
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "refund.failed",
      refundSync: {
        eventId: "ev_expanded_charge",
        providerPaymentId: "pi_ref",
        providerChargeId: "ch_obj",
        cumulativeRefundedCents: 100,
        currency: null,
        allowDecrease: true,
      },
    });

    stripeState.chargesRetrieve.mockResolvedValue({
      id: "ch_obj",
      payment_intent: null,
      amount_refunded: 0,
    });
    stripeState.constructEventAsync.mockResolvedValue({
      type: "refund.failed",
      id: "ev_unmatched",
      data: { object: { charge: "ch_obj", payment_intent: null } },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "refund.failed",
    });
  });

  it("returns no refund sync for charge.refunded without a payment intent", async () => {
    stripeState.constructEventAsync.mockReset();
    stripeState.constructEventAsync.mockResolvedValue({
      type: "charge.refunded",
      id: "ev_orphan",
      data: { object: { id: "ch_orphan", payment_intent: null } },
    });
    expect(await provider().verifyWebhook("{}", signedHeaders())).toEqual({
      type: "charge.refunded",
    });
  });
});

describe("createStripeProvider.refund / findSessionIdForPayment", () => {
  it("creates a refund against the session payment intent with a scoped idempotency key", async () => {
    stripeState.sessionsRetrieve.mockReset();
    stripeState.sessionsRetrieve.mockResolvedValue({
      id: "cs_9",
      payment_intent: "pi_9",
    });
    stripeState.refundsCreate.mockReset();
    stripeState.refundsCreate.mockResolvedValue({
      id: "re_9",
      status: "succeeded",
    });
    const provider = createStripeProvider(captureDb().db, "sk", "whsec");

    expect(await provider.refund?.("cs_9")).toEqual({
      id: "re_9",
      status: "succeeded",
      providerStatus: "succeeded",
    });
    expect(stripeState.refundsCreate).toHaveBeenCalledWith(
      { payment_intent: "pi_9" },
      { idempotencyKey: "refund-cs_9" },
    );

    await provider.refund?.("cs_9", { idempotencyKey: "custom-key" });
    expect(stripeState.refundsCreate).toHaveBeenLastCalledWith(
      { payment_intent: "pi_9" },
      { idempotencyKey: "custom-key" },
    );
  });

  it("throws when the session has no payment intent", async () => {
    stripeState.sessionsRetrieve.mockReset();
    stripeState.sessionsRetrieve.mockResolvedValue({
      id: "cs_10",
      payment_intent: null,
    });
    const provider = createStripeProvider(captureDb().db, "sk", "whsec");
    await expect(provider.refund?.("cs_10")).rejects.toThrow(
      "No payment intent found for this session",
    );
  });

  it("finds a session id for a payment intent", async () => {
    stripeState.sessionsList.mockReset();
    stripeState.sessionsList.mockResolvedValue({ data: [{ id: "cs_11" }] });
    const provider = createStripeProvider(captureDb().db, "sk", "whsec");
    expect(await provider.findSessionIdForPayment?.("pi_11")).toBe("cs_11");
    expect(stripeState.sessionsList).toHaveBeenCalledWith({
      payment_intent: "pi_11",
      limit: 1,
    });

    stripeState.sessionsList.mockResolvedValue({ data: [] });
    expect(await provider.findSessionIdForPayment?.("pi_12")).toBeNull();
  });
});
