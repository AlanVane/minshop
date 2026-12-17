import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTgeQuotePayload,
  createTgeLabelProvider,
  decodeTgeShipmentId,
  encodeTgeShipmentId,
  labelUrlFromTge,
  parseTgeRates,
  pickTgeLabel,
  purchaseTgeLabel,
  splitPersonName,
  tgeCommodityDetails,
} from "./tge";
import type { LabelRate } from "./labelProvider";
import type { CustomsDeclaration } from "./customs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const from = {
  name: "Ada Lovelace",
  street1: "1 Analytical Engine",
  city: "London",
  state: "",
  zip: "SW1A 1AA",
  country: "GB",
  email: "ship@example.com",
  phone: "02079460000",
};

const to = {
  name: "Charles Babbage",
  line1: "2 Difference St",
  line2: null,
  city: "Manchester",
  state: null,
  postal: "M1 1AE",
  country: "GB",
  email: "buyer@example.com",
};

const parcel = { length: 30, width: 20, height: 10, weightGrams: 1500 };

describe("splitPersonName", () => {
  it("splits forename and surname", () => {
    expect(splitPersonName("Ada Lovelace")).toEqual({
      forename: "Ada",
      surname: "Lovelace",
    });
  });
  it("uses a dash surname for a single token", () => {
    expect(splitPersonName("Store")).toEqual({
      forename: "Store",
      surname: "-",
    });
  });
});

describe("buildTgeQuotePayload", () => {
  it("sends kg/cm and order summary", () => {
    const body = buildTgeQuotePayload(
      from,
      to,
      parcel,
      "g",
      42.5,
      "GBP",
      "ord_abc",
    );
    const shipment = body.Shipment as {
      Consignment: {
        ConsignmentSummary: string;
        ConsignmentValue: number;
        Packages: Array<{ Weight: number; Length: number }>;
      };
      CollectionAddress: {
        Forename: string;
        Surname: string;
        EmailAddress: string;
      };
    };
    expect(shipment.Consignment.ConsignmentSummary).toBe("Order ord_abc");
    expect(shipment.Consignment.ConsignmentValue).toBe(42.5);
    expect(shipment.Consignment.Packages[0]).toMatchObject({
      Weight: 1.5,
      Length: 30,
    });
    expect(shipment.CollectionAddress).toMatchObject({
      Forename: "Ada",
      Surname: "Lovelace",
      EmailAddress: "ship@example.com",
    });
  });

  it("converts inches to cm when the store uses lb", () => {
    const body = buildTgeQuotePayload(
      from,
      to,
      { ...parcel, length: 10 },
      "lb",
      10,
      "GBP",
    );
    const pkg = (
      body.Shipment as { Consignment: { Packages: Array<{ Length: number }> } }
    ).Consignment.Packages[0]!;
    expect(pkg.Length).toBeCloseTo(25.4, 5);
  });

  it("embeds commodity details and EORI for international", () => {
    const customs: CustomsDeclaration = {
      currency: "GBP",
      eori: "GB123",
      vatNumber: "GB456",
      items: [
        {
          description: "Tee",
          quantity: 2,
          unitValueMajor: 12.5,
          unitWeightGrams: 200,
          hsCode: "610910",
          originCountry: "GB",
        },
      ],
    };
    const intlTo = { ...to, country: "FR" };
    const body = buildTgeQuotePayload(
      from,
      intlTo,
      parcel,
      "g",
      25,
      "GBP",
      "ord_1",
      customs,
    );
    const shipment = body.Shipment as {
      Consignment: { Packages: Array<{ CommodityDetails: unknown[] }> };
      CollectionAddress: { EORINumber?: string; VATNumber?: string };
    };
    expect(shipment.CollectionAddress.EORINumber).toBe("GB123");
    expect(shipment.CollectionAddress.VATNumber).toBe("GB456");
    expect(shipment.Consignment.Packages[0]!.CommodityDetails).toEqual(
      tgeCommodityDetails(customs),
    );
    expect(tgeCommodityDetails(customs)[0]).toMatchObject({
      CommodityCode: "610910",
      UnitWeight: 0.2,
      NumberOfUnits: 2,
    });
  });
});

describe("parseTgeRates", () => {
  it("maps services to LabelRate sorted by GBP gross without collection", () => {
    const rates = parseTgeRates([
      {
        ServiceID: 2,
        ServiceName: "Slow",
        CarrierName: "DPD",
        TransitTimeEstimate: "3+",
        TotalCost: { TotalCostGrossWithoutCollection: 12.5 },
      },
      {
        ServiceID: 1,
        ServiceName: "Fast",
        CarrierName: "DHL",
        TransitTimeEstimate: "1",
        TotalCost: { TotalCostGrossWithoutCollection: 9.99 },
      },
    ]);
    expect(rates).toEqual([
      {
        rateId: "1",
        provider: "DHL",
        service: "Fast",
        amountCents: 999,
        currency: "GBP",
        estimatedDays: 1,
      },
      {
        rateId: "2",
        provider: "DPD",
        service: "Slow",
        amountCents: 1250,
        currency: "GBP",
        estimatedDays: 3,
      },
    ]);
  });

  it("takes the upper bound of a transit range", () => {
    const days = (estimate: string) =>
      parseTgeRates([
        {
          ServiceID: 1,
          TransitTimeEstimate: estimate,
          TotalCost: { TotalCostGrossWithoutCollection: 10 },
        },
      ])[0]?.estimatedDays;
    expect(days("24-48")).toBe(48);
    expect(days("3+")).toBe(3);
    expect(days("1")).toBe(1);
  });
});

describe("encodeTgeShipmentId / decodeTgeShipmentId", () => {
  it("round-trips quote id and rates", () => {
    const rates: LabelRate[] = [
      {
        rateId: "53",
        provider: "DHL",
        service: "Express",
        amountCents: 1000,
        currency: "GBP",
        estimatedDays: 2,
      },
    ];
    const id = encodeTgeShipmentId(183, rates);
    expect(id.startsWith("tge:")).toBe(true);
    expect(decodeTgeShipmentId(id)).toEqual({ quoteId: 183, rates });
  });

  it("rejects non-tge ids", () => {
    expect(decodeTgeShipmentId("shippo_abc")).toBeNull();
  });
});

describe("pickTgeLabel / labelUrlFromTge", () => {
  it("prefers Primary Thermal then DownloadURL", () => {
    const label = pickTgeLabel([
      { LabelRole: "Collection", LabelSize: "A4", DownloadURL: "https://x/c" },
      { LabelRole: "Primary", LabelSize: "A4", DownloadURL: "https://x/a4" },
      {
        LabelRole: "Primary",
        LabelSize: "Thermal",
        DownloadURL: "https://x/th",
      },
    ]);
    expect(label?.DownloadURL).toBe("https://x/th");
    expect(labelUrlFromTge(label!)).toBe("https://x/th");
  });

  it("falls back to a data URL when only LabelContent is present", () => {
    expect(labelUrlFromTge({ LabelContent: "JVBERi0x" })).toBe(
      "data:application/pdf;base64,JVBERi0x",
    );
  });
});

describe("createTgeLabelProvider", () => {
  const creds = { apiKey: "k", password: "p", environment: "staging" as const };

  it("refuses quote without email/phone", async () => {
    const provider = createTgeLabelProvider(creds);
    const result = await provider.fetchRates({
      from: { ...from, email: undefined, phone: undefined },
      to,
      parcel,
      weightUnit: "g",
      consignmentValueMajor: 20,
      currency: "GBP",
    });
    expect(result.ok).toBe(false);
  });

  it("refuses an international quote with no customs declaration before calling out", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const provider = createTgeLabelProvider(creds);
    const result = await provider.fetchRates({
      from,
      to: { ...to, country: "FR" },
      parcel,
      weightUnit: "g",
      consignmentValueMajor: 20,
      currency: "GBP",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/customs declaration/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("quotes, re-lists via shipment id, and books", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("GetQuote")) {
        return new Response(
          JSON.stringify({
            Status: "SUCCESS",
            QuoteID: 99,
            ServiceResults: [
              {
                ServiceID: 7,
                ServiceName: "TG Parcel",
                CarrierName: "Royal Mail",
                TransitTimeEstimate: "2",
                TotalCost: { TotalCostGrossWithoutCollection: 5.5 },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          Status: "SUCCESS",
          OrderReference: "TP-1",
          TrackingURL: "https://track.example/1",
          Labels: [
            {
              LabelRole: "Primary",
              LabelSize: "A4",
              AirWaybillReference: "AWB1",
              DownloadURL: "https://labels.example/1.pdf",
            },
          ],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const provider = createTgeLabelProvider(creds);
    const quoted = await provider.fetchRates({
      from,
      to,
      parcel,
      weightUnit: "g",
      consignmentValueMajor: 20,
      currency: "GBP",
      orderPublicId: "ord_1",
    });
    expect(quoted.ok).toBe(true);
    if (!quoted.ok) return;
    expect(quoted.value.rates[0]?.provider).toBe("Royal Mail");

    const listed = await provider.getRates(quoted.value.shipmentId);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;

    const bought = await provider.purchase(
      listed.value[0]!,
      "ord_1",
      quoted.value.shipmentId,
    );
    expect(bought).toMatchObject({
      ok: true,
      value: {
        transactionId: "TP-1",
        trackingNumber: "AWB1",
        labelUrl: "https://labels.example/1.pdf",
      },
    });
    expect(provider.carrierCodeFor("Royal Mail")).toBe("royal_mail");
  });

  it("reports that reconcile is unavailable", async () => {
    const provider = createTgeLabelProvider(creds);
    const outcome = await provider.findTransactionForRate("7", "DHL");
    expect(outcome.ok).toBe(false);
  });
});

describe("purchaseTgeLabel outcome classification", () => {
  const creds = { apiKey: "k", password: "p", environment: "staging" as const };
  const rate: LabelRate = {
    rateId: "7",
    provider: "DHL",
    service: "Express",
    amountCents: 1000,
    currency: "GBP",
    estimatedDays: 2,
  };
  const shipmentId = encodeTgeShipmentId(99, [rate]);
  const respond = (body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
    );

  it("a FAIL is definite and safe to retry", async () => {
    respond({ Status: "FAIL", Notifications: [{ Message: "No service" }] });
    const result = await purchaseTgeLabel(creds, shipmentId, rate, "ord_1");
    expect(result).toEqual({
      ok: false,
      error: "No service",
      uncertain: false,
    });
  });

  it("an unrecognised status is uncertain, never a definite failure", async () => {
    respond({ Status: "PENDING" });
    const result = await purchaseTgeLabel(creds, shipmentId, rate, "ord_1");
    expect(result).toMatchObject({ ok: false, uncertain: true });
  });

  it("SUCCESS without a label is uncertain — the booking may exist", async () => {
    respond({ Status: "SUCCESS", OrderReference: "TP-1" });
    const result = await purchaseTgeLabel(creds, shipmentId, rate, "ord_1");
    expect(result).toMatchObject({ ok: false, uncertain: true });
  });

  it("pins the package into the provider reference for shipment-scoped bookings", async () => {
    const spy = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ Status: "FAIL" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", spy);
    await purchaseTgeLabel(
      creds,
      shipmentId,
      rate,
      "ord_42",
      undefined,
      "shp_7",
    );
    const body = JSON.parse(String(spy.mock.calls[0]?.[1]?.body));
    expect(body.BookDetails.YourReference).toBe("ord_42 / shp_7");
  });

  it("keeps the bare order id for an order-level booking", async () => {
    const spy = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ Status: "FAIL" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", spy);
    await purchaseTgeLabel(creds, shipmentId, rate, "ord_42");
    const body = JSON.parse(String(spy.mock.calls[0]?.[1]?.body));
    expect(body.BookDetails.YourReference).toBe("ord_42");
  });
});

describe("TGE branch coverage extras", () => {
  const liveCreds = { apiKey: "k", password: "p" };
  const rate: LabelRate = {
    rateId: "7",
    provider: "DHL",
    service: "Express",
    amountCents: 1000,
    currency: "GBP",
    estimatedDays: 2,
  };
  const okQuote = (over: Record<string, unknown> = {}) =>
    new Response(
      JSON.stringify({
        Status: "SUCCESS",
        QuoteID: 12,
        ServiceResults: [
          {
            ServiceID: 7,
            ServiceName: "Express",
            CarrierName: "DHL",
            TransitTimeEstimate: "2",
            TotalCost: { TotalCostGrossWithoutCollection: 5 },
          },
        ],
        ...over,
      }),
      { status: 200 },
    );
  const quoteInput = (over: Record<string, unknown> = {}) =>
    ({
      from,
      to,
      parcel,
      weightUnit: "g",
      consignmentValueMajor: 10,
      currency: "GBP",
      ...over,
    }) as never;

  it("handles blank names and missing optional address/contact fields", () => {
    expect(splitPersonName("   ")).toEqual({ forename: "Store", surname: "-" });

    const body = buildTgeQuotePayload(
      {
        ...from,
        email: undefined,
        phone: undefined,
        state: "Greater London",
      } as never,
      { ...to, line2: "Suite 2", state: "Lancashire", email: "   " } as never,
      parcel,
      "g",
      10,
      "GBP",
    );
    const shipment = body.Shipment as {
      CollectionAddress: { County?: string; EmailAddress: string };
      DeliveryAddress: {
        AddressLineTwo?: string;
        County?: string;
        EmailAddress: string;
      };
    };
    expect(shipment.CollectionAddress.County).toBe("Greater London");
    expect(shipment.CollectionAddress.EmailAddress).toBe("");
    expect(shipment.DeliveryAddress).toMatchObject({
      AddressLineTwo: "Suite 2",
      County: "Lancashire",
      EmailAddress: "",
    });

    const inherited = buildTgeQuotePayload(
      from,
      { ...to, email: undefined } as never,
      parcel,
      "g",
      10,
      "GBP",
    );
    expect(
      (inherited.Shipment as { DeliveryAddress: { EmailAddress: string } })
        .DeliveryAddress.EmailAddress,
    ).toBe("ship@example.com");
  });

  it("skips malformed services and returns null transit estimates", () => {
    expect(parseTgeRates(undefined)).toEqual([]);
    const rates = parseTgeRates([
      {
        ServiceID: 1,
        TotalCost: { TotalCostGrossWithoutCollection: 10 },
      },
      {
        ServiceID: null as never,
        TotalCost: { TotalCostGrossWithoutCollection: 10 },
      },
      { ServiceID: 3 },
      { ServiceID: 4, TotalCost: { TotalCostGrossWithoutCollection: -1 } },
    ]);
    expect(rates).toEqual([
      {
        rateId: "1",
        provider: "Transglobal",
        service: "Service 1",
        amountCents: 1000,
        currency: "GBP",
        estimatedDays: null,
      },
    ]);
  });

  it("rejects structurally invalid encoded shipment ids", () => {
    const raw = (value: unknown) =>
      `tge:${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
    expect(decodeTgeShipmentId(raw({ q: "x", r: [] }))).toBeNull();
    expect(decodeTgeShipmentId(raw({ q: 1, r: null }))).toBeNull();
    expect(decodeTgeShipmentId("tge:@@@")).toBeNull();
  });

  it("picks labels without a Primary role and falls through sizes", () => {
    expect(pickTgeLabel(undefined)).toBeNull();
    expect(pickTgeLabel([])).toBeNull();
    expect(
      pickTgeLabel([{ LabelRole: "Collection", LabelSize: "A4" }])?.LabelSize,
    ).toBe("A4");
    expect(
      pickTgeLabel([{ LabelRole: "Collection", LabelSize: "Letter" }])
        ?.LabelSize,
    ).toBe("Letter");
    expect(
      pickTgeLabel([
        { LabelRole: "Primary", LabelSize: "Letter" },
        { LabelRole: "Primary", LabelSize: "Thermal" },
      ])?.LabelSize,
    ).toBe("Thermal");
  });

  it("validates contact, value, customs, and currency inputs", async () => {
    const provider = createTgeLabelProvider(liveCreds);
    for (const consignmentValueMajor of [undefined, Number.NaN, 0, -1]) {
      const result = await provider.fetchRates(
        quoteInput({ consignmentValueMajor }),
      );
      expect(result.ok).toBe(false);
    }

    const emptyCustoms = await provider.fetchRates(
      quoteInput({
        to: { ...to, country: "FR" },
        customs: { currency: "GBP", items: [] },
      }),
    );
    expect(emptyCustoms.ok).toBe(false);

    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      okQuote(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const allowedCustoms = await provider.fetchRates(
      quoteInput({
        to: { ...to, country: "FR" },
        currency: undefined,
        customs: {
          currency: "GBP",
          items: [
            {
              description: "Tee",
              quantity: 1,
              unitValueMajor: 1,
              unitWeightGrams: 100,
              hsCode: "6109",
              originCountry: "GB",
            },
          ],
        },
      }),
    );
    expect(allowedCustoms.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain(
      "services3.transglobalexpress.co.uk/Quote/V2/GetQuote",
    );
    expect(url).not.toContain("staging");
    const body = JSON.parse(String(init.body));
    expect(body.Shipment.Consignment.ConsignmentCurrency.CurrencyCode).toBe(
      "GBP",
    );
  });

  it("classifies unreachable, unreadable, and non-2xx quote responses", async () => {
    const provider = createTgeLabelProvider(liveCreds);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      uncertain: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 200 })),
    );
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("200"),
      uncertain: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json", { status: 400 })),
    );
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      uncertain: false,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ Notifications: [{ Message: "backend down" }] }),
            { status: 500 },
          ),
      ),
    );
    await expect(provider.fetchRates(quoteInput())).resolves.toEqual({
      ok: false,
      error: "backend down",
      uncertain: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({}), { status: 400 })),
    );
    await expect(provider.fetchRates(quoteInput())).resolves.toEqual({
      ok: false,
      error: expect.stringContaining("400"),
      uncertain: false,
    });
  });

  it("maps quote status, quote id, and empty rate failures", async () => {
    const provider = createTgeLabelProvider(liveCreds);
    const mockQuote = (body: unknown) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
      );

    mockQuote({ Status: "FAIL", Notifications: [{ Message: "bad quote" }] });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: "bad quote",
    });

    mockQuote({ Status: "FAIL" });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("FAIL"),
    });

    mockQuote({});
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("unknown"),
    });

    mockQuote({
      Status: "PARTIAL",
      QuoteID: 5,
      ServiceResults: [
        { ServiceID: 1, TotalCost: { TotalCostGrossWithoutCollection: 1 } },
      ],
    });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: true,
    });

    mockQuote({ Status: "SUCCESS", ServiceResults: [] });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("quote"),
    });

    mockQuote({
      Status: "SUCCESS",
      QuoteID: 0,
      Notifications: [{ Message: "no quote id" }],
      ServiceResults: [],
    });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: "no quote id",
    });

    mockQuote({ Status: "SUCCESS", QuoteID: 9 });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining("service"),
    });

    mockQuote({
      Status: "SUCCESS",
      QuoteID: 9,
      ServiceResults: [],
      Notifications: [{ Message: "no services" }],
    });
    await expect(provider.fetchRates(quoteInput())).resolves.toMatchObject({
      ok: false,
      error: "no services",
    });
  });

  it("reports unreadable shipment ids and empty rate lists", async () => {
    const provider = createTgeLabelProvider(liveCreds);
    const bad = await provider.getRates("not-tge");
    expect(bad.ok).toBe(false);
    const expired = await provider.getRates(encodeTgeShipmentId(1, []));
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.error).toMatch(/expired/i);
  });

  it("rejects invalid shipment ids and service ids before booking", async () => {
    const badShipment = await purchaseTgeLabel(liveCreds, "not-tge", rate);
    expect(badShipment.ok).toBe(false);
    const shipmentId = encodeTgeShipmentId(1, [rate]);
    const badService = await purchaseTgeLabel(liveCreds, shipmentId, {
      ...rate,
      rateId: "abc",
    });
    expect(badService.ok).toBe(false);
  });

  it("uses live booking endpoints by default and handles book errors and missing fields", async () => {
    const shipmentId = encodeTgeShipmentId(1, [rate]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    await expect(
      purchaseTgeLabel(liveCreds, shipmentId, rate, "ord_1"),
    ).resolves.toMatchObject({ ok: false, uncertain: true });

    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(
          JSON.stringify({
            Status: "SUCCESS",
            OrderReference: "TP-2",
            Labels: [{ DownloadURL: "https://labels.example/2.pdf" }],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const success = await purchaseTgeLabel(
      liveCreds,
      shipmentId,
      rate,
      "ord_1",
    );
    expect(fetchMock.mock.calls[0]![0]).toContain("/Book/V2/BookShipment");
    expect(fetchMock.mock.calls[0]![0]).not.toContain("staging");
    expect(success).toMatchObject({
      ok: true,
      value: {
        transactionId: "TP-2",
        trackingNumber: "TP-2",
        trackingUrl: null,
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              Status: "SUCCESS",
              Labels: [{ DownloadURL: "https://labels.example/3.pdf" }],
            }),
            { status: 200 },
          ),
      ),
    );
    const noTracking = await purchaseTgeLabel(
      liveCreds,
      shipmentId,
      rate,
      "ord_1",
    );
    expect(noTracking.ok).toBe(false);
  });

  it("blocks provider purchase without a shipment id and localizes the message", async () => {
    const provider = createTgeLabelProvider(liveCreds);
    const fallback = await provider.purchase(rate, "ord_1", "");
    expect(fallback.ok).toBe(false);
    if (!fallback.ok) expect(fallback.error).toMatch(/expired/i);

    const localized = await provider.purchase(rate, "ord_1", "", {
      t: () => "custom expired",
    } as never);
    expect(localized).toEqual({ ok: false, error: "custom expired" });
  });
});
