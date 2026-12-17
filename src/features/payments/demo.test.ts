import { describe, expect, it, vi, beforeEach } from "vitest";
import { createDemoProvider, DEMO_CHECKOUT_TTL_SECONDS } from "./demo";
import type { CreateCheckoutParams } from "./provider";

const created = vi.hoisted(() => [] as unknown[][]);
vi.mock("./lightning/pending", () => ({
  createPendingPayment: (...args: unknown[]) => {
    created.push(args);
    return Promise.resolve();
  },
}));

function params(
  overrides: Partial<CreateCheckoutParams> = {},
): CreateCheckoutParams {
  return {
    successUrl: "https://shop.test/thanks",
    cancelUrl: "https://shop.test/cart",
    lineItems: [
      { name: "Tee", currency: "GBP", amountCents: 1000, quantity: 2 },
      { name: "Sticker", currency: "GBP", amountCents: 500, quantity: 1 },
    ],
    metadata: { public_id: "pub_1", reservation_id: "res_1" },
    ...overrides,
  };
}

beforeEach(() => {
  created.length = 0;
});

describe("demo provider", () => {
  it("charges only the selected shipping, never options[0]", async () => {
    await createDemoProvider(null as never).createCheckout(params());
    const row = created[0]![1] as Record<string, unknown>;
    expect(row.amountTotalCents).toBe(2500); // subtotal only
    expect(row.shippingCents).toBe(0);
    expect(row.shippingLabel).toBeNull();
  });

  it("records backend demo, address, email, and reservation on the pending row", async () => {
    await createDemoProvider(null as never).createCheckout(
      params({
        selectedShipping: {
          amountCents: 400,
          label: "Royal Mail 48",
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
      }),
    );
    const row = created[0]![1] as Record<string, unknown>;
    expect(row).toMatchObject({
      publicId: "pub_1",
      paymentHash: "demo_pub_1",
      backend: "demo",
      bolt11: null,
      amountSat: null,
      amountTotalCents: 2900,
      currency: "GBP",
      email: "buyer@example.com",
      shippingCents: 400,
      shippingLabel: "Royal Mail 48",
      shippingWeightGrams: 350,
      deliveryMethod: "shipping",
      reservationId: "res_1",
      expiresAt: expect.any(String),
    });
    expect(row.shipAddressJson).toBe(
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
  });

  it("addresses the pay URL by access token, falling back to the public id", async () => {
    const byToken = await createDemoProvider(null as never).createCheckout(
      params({ accessToken: "tok" }),
    );
    expect(byToken.url).toBe(new URL("/pay/tok", params().successUrl).href);
    const byPublic = await createDemoProvider(null as never).createCheckout(
      params({ accessToken: undefined }),
    );
    expect(byPublic.url).toBe(new URL("/pay/pub_1", params().successUrl).href);
  });

  it("expires pending demo rows after a fixed 24h window", async () => {
    await createDemoProvider(null as never).createCheckout(params());
    const row = created[0]![1] as Record<string, unknown>;
    const delta =
      (new Date(row.expiresAt as string).getTime() - Date.now()) / 1000;
    expect(delta).toBeGreaterThan(DEMO_CHECKOUT_TTL_SECONDS - 5);
    expect(delta).toBeLessThanOrEqual(DEMO_CHECKOUT_TTL_SECONDS + 1);
  });

  it("rejects webhooks — demo settles in-page only", async () => {
    await expect(
      createDemoProvider(null as never).verifyWebhook("p", new Headers()),
    ).rejects.toThrow();
  });

  it("generates ids and defaults currency and reservation when metadata is absent", async () => {
    await createDemoProvider(null as never).createCheckout(
      params({ metadata: undefined, lineItems: [] }),
    );
    const row = created[0]![1] as Record<string, unknown>;
    expect(row.publicId).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.currency).toBe("usd");
    expect(row.reservationId).toBeNull();
    expect(row.amountTotalCents).toBe(0);
  });
});
