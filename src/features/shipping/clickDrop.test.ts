import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildClickDropCreatePayload,
  clickDropDashboardUrl,
  clickDropLooksDespatched,
  clickDropOrdersListUrl,
  fetchClickDropOrder,
  isClickDropPushClaimActive,
  isoOrderDate,
  packageFormatForWeightGrams,
  pushOrderToClickDrop,
} from "./clickDrop";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const order = {
  public_id: "ord_abc123",
  email: "buyer@example.com",
  amount_total_cents: 2500,
  shipping_cents: 400,
  discount_cents: 0,
  tax_cents: 0,
  currency: "GBP",
  shipping_weight_grams: 750,
  created_at: "2026-08-27 12:00:00",
};

const shipTo = {
  name: "Ada Lovelace",
  line1: "1 Analytical Engine",
  line2: null,
  city: "London",
  state: null,
  postal: "SW1A 1AA",
  country: "GB",
};

describe("packageFormatForWeightGrams", () => {
  it("picks formats by the current Royal Mail weight bands", () => {
    expect(packageFormatForWeightGrams(50)).toBe("letter");
    expect(packageFormatForWeightGrams(100)).toBe("letter");
    expect(packageFormatForWeightGrams(101)).toBe("largeLetter");
    expect(packageFormatForWeightGrams(750)).toBe("largeLetter");
    expect(packageFormatForWeightGrams(751)).toBe("smallParcel");
    expect(packageFormatForWeightGrams(2000)).toBe("smallParcel");
    expect(packageFormatForWeightGrams(2001)).toBe("mediumParcel");
    expect(packageFormatForWeightGrams(20000)).toBe("mediumParcel");
    expect(packageFormatForWeightGrams(20001)).toBe("largeParcel");
  });
});

describe("isoOrderDate", () => {
  it("treats D1 naive timestamps as UTC", () => {
    expect(isoOrderDate("2026-08-27 12:00:00")).toBe(
      "2026-08-27T12:00:00.000Z",
    );
  });

  it("accepts explicit ISO timestamps, offsets, and falls back on invalid input", () => {
    expect(isoOrderDate("2026-08-27T12:00:00Z")).toBe(
      "2026-08-27T12:00:00.000Z",
    );
    expect(isoOrderDate("2026-08-27T12:00:00+01:00")).toBe(
      "2026-08-27T11:00:00.000Z",
    );
    expect(isoOrderDate("not a date")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });
});

describe("clickDropDashboardUrl", () => {
  it("points at the C&D order path", () => {
    expect(clickDropDashboardUrl(12345)).toBe(
      "https://business.parcel.royalmail.com/orders/12345",
    );
  });
});

describe("clickDropOrdersListUrl", () => {
  it("points at the C&D orders list path", () => {
    expect(clickDropOrdersListUrl()).toBe(
      "https://business.parcel.royalmail.com/orders/",
    );
  });
});

describe("isClickDropPushClaimActive", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");

  it("is false with no claim", () => {
    expect(isClickDropPushClaimActive(null, now)).toBe(false);
  });
  it("is true while the claim is inside the lease", () => {
    expect(isClickDropPushClaimActive("2026-12-16 11:59:55", now)).toBe(true);
    expect(isClickDropPushClaimActive("2026-12-16 12:00:00", now)).toBe(true);
  });
  it("expires exactly at the lease boundary", () => {
    // Lease is 10 minutes: 11:50:00 + lease === now, so now - claimedAt is not
    // less than the lease and the claim has expired.
    expect(isClickDropPushClaimActive("2026-12-16 11:50:00.001", now)).toBe(
      true,
    );
    expect(isClickDropPushClaimActive("2026-12-16 11:50:00", now)).toBe(false);
    expect(isClickDropPushClaimActive("2026-12-16 11:49:59", now)).toBe(false);
  });
  it("is false for an unparseable timestamp", () => {
    expect(isClickDropPushClaimActive("not-a-timestamp", now)).toBe(false);
  });
  it("reads a D1 naive UTC timestamp as UTC", () => {
    expect(
      isClickDropPushClaimActive(
        "2026-12-16 12:00:00",
        Date.parse("2026-12-16T12:00:01Z"),
      ),
    ).toBe(true);
    expect(
      isClickDropPushClaimActive(
        "2026-12-16 12:00:00",
        Date.parse("2026-12-16T12:10:01Z"),
      ),
    ).toBe(false);
  });
});

describe("buildClickDropCreatePayload", () => {
  it("maps order + address + line items", () => {
    const body = buildClickDropCreatePayload({
      order,
      shipTo,
      items: [{ name: "Widget", price_cents: 2100, quantity: 1 }],
    });
    const item = (body.items as Array<Record<string, unknown>>)[0]!;
    expect(item.orderReference).toBe("ord_abc123");
    expect(item.subtotal).toBe(21);
    expect(item.shippingCostCharged).toBe(4);
    expect(item.total).toBe(25);
    expect(item.currencyCode).toBe("GBP");
    const recipient = item.recipient as {
      address: { postcode: string; countryCode: string };
    };
    expect(recipient.address).toMatchObject({
      postcode: "SW1A 1AA",
      countryCode: "GB",
    });
    const pkg = (
      item.packages as Array<{
        weightInGrams: number;
        packageFormatIdentifier: string;
      }>
    )[0]!;
    expect(pkg.weightInGrams).toBe(750);
    expect(pkg.packageFormatIdentifier).toBe("largeLetter");
  });
});

describe("clickDropLooksDespatched", () => {
  const base = {
    orderIdentifier: 1,
    orderReference: null,
    trackingNumber: null,
    printedOn: null,
    shippedOn: null,
    manifestedOn: null,
  };
  it("is false until print/ship/manifest/tracking", () => {
    expect(clickDropLooksDespatched(base)).toBe(false);
  });
  it("is true when tracking or printed", () => {
    expect(clickDropLooksDespatched({ ...base, trackingNumber: "AB1" })).toBe(
      true,
    );
    expect(
      clickDropLooksDespatched({ ...base, printedOn: "2026-01-01T00:00:00Z" }),
    ).toBe(true);
  });
});

describe("fetchClickDropOrder", () => {
  it("parses a list response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify([
              {
                orderIdentifier: 42,
                trackingNumber: "TT1",
                printedOn: "2026-08-27T10:00:00Z",
              },
            ]),
            { status: 200 },
          ),
      ),
    );
    const result = await fetchClickDropOrder("key", 42);
    expect(result).toMatchObject({
      ok: true,
      value: { orderIdentifier: 42, trackingNumber: "TT1" },
    });
    expect(result.ok && clickDropLooksDespatched(result.value)).toBe(true);
  });

  it("flags a deleted remote order as notFound", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 })),
    );
    const result = await fetchClickDropOrder("key", 42);
    expect(result).toMatchObject({ ok: false, notFound: true });
  });

  it("treats 410 as the same terminal notFound", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 410 })),
    );
    const result = await fetchClickDropOrder("key", 42);
    expect(result).toMatchObject({ ok: false, notFound: true });
  });

  it("handles 401, non-JSON errors, message-less errors, object payloads, and empty payloads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 401 })),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("API key"),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 400 })),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: false,
      uncertain: false,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: false,
      uncertain: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 400 })),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("400"),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ orderIdentifier: 42, trackingNumber: "TT2" }),
            { status: 200 },
          ),
      ),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: true,
      value: { orderIdentifier: 42, trackingNumber: "TT2" },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })),
    );
    await expect(fetchClickDropOrder("key", 42)).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("empty"),
    });
  });
});

describe("pushOrderToClickDrop", () => {
  it("returns dashboard url on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              successCount: 1,
              errorsCount: 0,
              createdOrders: [
                { orderIdentifier: 99, orderReference: "ord_abc123" },
              ],
            }),
            { status: 200 },
          ),
      ),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [{ name: "Widget", price_cents: 2100, quantity: 1 }],
    });
    expect(result).toEqual({
      ok: true,
      value: {
        orderIdentifier: 99,
        orderReference: "ord_abc123",
        dashboardUrl: "https://business.parcel.royalmail.com/orders/99",
        trackingNumber: null,
      },
    });
  });

  it("surfaces create errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              successCount: 0,
              errorsCount: 1,
              failedOrders: [
                { errors: [{ errorMessage: "Invalid postcode" }] },
              ],
            }),
            { status: 400 },
          ),
      ),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("Invalid postcode");
  });

  it("refuses to push an order with no packed weight", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await pushOrderToClickDrop("key", {
      order: { ...order, shipping_weight_grams: null },
      shipTo,
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("no packed weight");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an incomplete recipient address before calling the API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo: { ...shipTo, name: "" },
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("address");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles 401, message-less errors, missing created ids, and uncertain classification", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 401 })),
    );
    await expect(
      pushOrderToClickDrop("key", { order, shipTo, items: [] }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("API key"),
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 400 })),
    );
    await expect(
      pushOrderToClickDrop("key", { order, shipTo, items: [] }),
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("400"),
    });

    const emptyIdCases: Array<[unknown, boolean]> = [
      [{ createdOrders: [{}] }, true],
      [{ errorsCount: 1, successCount: 0, createdOrders: [{}] }, false],
      [{ errorsCount: 1, successCount: 1, createdOrders: [{}] }, true],
    ];
    for (const [body, uncertain] of emptyIdCases) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
      );
      const result = await pushOrderToClickDrop("key", {
        order,
        shipTo,
        items: [],
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/order id/i);
        expect(result.uncertain).toBe(uncertain);
      }
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ createdOrders: [{ orderIdentifier: 99 }] }),
            { status: 200 },
          ),
      ),
    );
    await expect(
      pushOrderToClickDrop("key", { order, shipTo, items: [] }),
    ).resolves.toMatchObject({
      ok: true,
      value: { orderIdentifier: 99, orderReference: null },
    });
  });
});

describe("pushOrderToClickDrop request", () => {
  it("posts the create payload with the API key and returns identifier/reference/tracking", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            successCount: 1,
            errorsCount: 0,
            createdOrders: [
              {
                orderIdentifier: 99,
                orderReference: "ord_abc123",
                trackingNumber: "TT123456789GB",
              },
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await pushOrderToClickDrop("secret-key", {
      order,
      shipTo,
      items: [{ name: "Widget", price_cents: 2100, quantity: 1 }],
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        orderIdentifier: 99,
        orderReference: "ord_abc123",
        trackingNumber: "TT123456789GB",
        dashboardUrl: "https://business.parcel.royalmail.com/orders/99",
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.parcel.royalmail.com/api/v1/orders");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer secret-key",
    );
    const body = JSON.parse(String(init.body));
    const item = body.items[0];
    expect(item.orderReference).toBe("ord_abc123");
    expect(item.total).toBe(25);
    expect(item.currencyCode).toBe("GBP");
    expect(item.orderDate).toBe("2026-08-27T12:00:00.000Z");
    expect(item.recipient.address).toMatchObject({
      fullName: "Ada Lovelace",
      postcode: "SW1A 1AA",
      countryCode: "GB",
    });
    expect(item.packages[0].weightInGrams).toBe(750);
    expect(item.packages[0].contents).toEqual([
      { name: "Widget", quantity: 1, unitValue: 21, unitWeightInGrams: 750 },
    ]);
  });
});

describe("pushOrderToClickDrop uncertainty", () => {
  it("treats a definite 4xx rejection as safe to retry", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              successCount: 0,
              errorsCount: 1,
              failedOrders: [
                { errors: [{ errorMessage: "Invalid postcode" }] },
              ],
            }),
            { status: 422 },
          ),
      ),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("Invalid postcode");
      expect(result.uncertain).toBeFalsy();
    }
  });

  it("marks a 4xx with an unreadable body as definite", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html>bad request</html>", {
            status: 400,
          }),
      ),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.uncertain).toBe(false);
  });

  it("marks an unreachable API as uncertain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result).toMatchObject({ ok: false, uncertain: true });
  });

  it("marks a 5xx as uncertain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: "gateway exploded" }), {
            status: 503,
          }),
      ),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result).toMatchObject({
      ok: false,
      error: "gateway exploded",
      uncertain: true,
    });
  });

  it("marks a 5xx with an unreadable body as uncertain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 500 })),
    );
    const result = await pushOrderToClickDrop("key", {
      order,
      shipTo,
      items: [],
    });
    expect(result).toMatchObject({ ok: false, uncertain: true });
    if (!result.ok) expect(result.error).toContain("500");
  });

  it("refuses a package above the 30 kg ceiling instead of clamping it", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await pushOrderToClickDrop("key", {
      order: { ...order, shipping_weight_grams: 30001 },
      shipTo,
      items: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("30 kg");
      expect(result.uncertain).toBeFalsy();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("buildClickDropCreatePayload contents", () => {
  type Contents = Array<Record<string, unknown>>;
  const contentsOf = (body: Record<string, unknown>): Contents => {
    const item = (
      body.items as Array<{
        packages: Array<{ contents: Contents }>;
      }>
    )[0]!;
    return item.packages[0]!.contents;
  };

  it("throws rather than sending a clamped payload above the ceiling", () => {
    expect(() =>
      buildClickDropCreatePayload({
        order: { ...order, shipping_weight_grams: 30001 },
        shipTo,
        items: [],
      }),
    ).toThrow(/30000/);
  });

  it("uses each item weight and otherwise splits weight across units", () => {
    const body = buildClickDropCreatePayload({
      order: { ...order, shipping_weight_grams: 750 },
      shipTo,
      items: [
        { name: "Heavy", price_cents: 500, quantity: 1, weightGrams: 400 },
        { name: "Light", price_cents: 500, quantity: 2 },
      ],
    });
    const contents = contentsOf(body);
    expect(contents[0]!.unitWeightInGrams).toBe(400);
    // 750 g split across 3 units (1 + 2), not across 2 lines.
    expect(contents[1]!.unitWeightInGrams).toBe(250);
  });

  it("maps customs facts and a SKU onto each line", () => {
    const body = buildClickDropCreatePayload({
      order,
      shipTo,
      items: [
        {
          name: "Widget",
          price_cents: 2100,
          quantity: 1,
          hsCode: "84713000",
          originCountryCode: "gb",
          customsDescription: "Laptop computer",
          sku: "widget-1",
        },
      ],
    });
    const contents = contentsOf(body);
    expect(contents[0]).toMatchObject({
      customsCode: "84713000",
      originCountryCode: "GBR",
      customsDescription: "Laptop computer",
      SKU: "widget-1",
    });
  });

  it("keeps subtotal goods-only, excluding tax and shipping", () => {
    const body = buildClickDropCreatePayload({
      order: {
        ...order,
        amount_total_cents: 2500,
        shipping_cents: 400,
        tax_cents: 200,
      },
      shipTo,
      items: [{ name: "Widget", price_cents: 1900, quantity: 1 }],
    });
    const item = (body.items as Array<Record<string, unknown>>)[0]!;
    expect(item.subtotal).toBe(19);
    expect(item.orderTax).toBe(2);
    expect(item.shippingCostCharged).toBe(4);
    expect(item.total).toBe(25);
  });

  it("falls back to GBP, a timestamp reference, and empty recipient fields", () => {
    const body = buildClickDropCreatePayload({
      order: {
        ...order,
        public_id: null,
        currency: "",
      },
      shipTo: {
        name: undefined,
        line1: undefined,
        line2: undefined,
        city: undefined,
        state: undefined,
        postal: undefined,
        country: undefined,
      } as never,
      items: [{ name: "Widget", price_cents: 2100, quantity: 1 }],
    });
    const item = (body.items as Array<Record<string, unknown>>)[0]!;
    expect(item.orderReference).toBe("order-2026-08-27 12:00:00");
    expect(item.currencyCode).toBe("GBP");
    expect(
      (item.recipient as { address: Record<string, unknown> }).address,
    ).toEqual({
      fullName: "Customer",
      addressLine1: "",
      city: "",
      countryCode: "GB",
    });
  });

  it("throws when the packed weight is missing", () => {
    expect(() =>
      buildClickDropCreatePayload({
        order: { ...order, shipping_weight_grams: null },
        shipTo,
        items: [],
      }),
    ).toThrow(/packed weight/);
  });
});
