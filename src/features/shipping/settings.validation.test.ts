import { describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../test/helpers/fakeD1";
import {
  documentToForm,
  migrationCandidate,
  parseRuntimeShippingConfig,
  parseShippingForm,
  validateShippingDocument,
  validateBuildTimeShipping,
  localizedShippingIssue,
  saveRuntimeShippingConfig,
  replaceInvalidShippingConfig,
  fingerprintRawConfig,
  SHIPPING_LIMITS,
  SHIPPING_SCHEMA_VERSION,
  SHIPPING_CONFIG_KEY,
  type RuntimeShippingConfig,
  type ShippingTranslator,
  type ShippingValidationError,
} from "./settings";
import { FREE_SHIPPING_LABEL, type ShippingConfig } from "./calculator";
import { formatWeightValue } from "./weight";

const tr: ShippingTranslator = {
  t: (key: string) => `<${key}>`,
  intl: "en-US",
};

const flat = (label = "Standard", amountCents = 500) => ({
  label,
  pricing: { type: "flat" as const, amountCents },
});

const zone = (overrides: Record<string, unknown> = {}) => ({
  name: "US zone",
  countries: ["US"],
  rates: [flat()],
  freeOverCents: null,
  ...overrides,
});

const makeDoc = (
  zones: unknown[] = [zone()],
  overrides: Record<string, unknown> = {},
): RuntimeShippingConfig =>
  ({
    schema: SHIPPING_SCHEMA_VERSION,
    revision: 1,
    enabled: true,
    packageWeightGrams: 0,
    zones,
    ...overrides,
  }) as never;

const errorsFor = (doc: RuntimeShippingConfig): ShippingValidationError[] =>
  validateShippingDocument(doc, tr);

const hasError = (
  errors: ShippingValidationError[],
  field: string | undefined,
  keyPart: string,
): boolean =>
  errors.some(
    (error) => error.field === field && String(error.message).includes(keyPart),
  );

describe("validateShippingDocument structural and limit rules", () => {
  it("validates document-wide fields and returns early for a non-array zone list", () => {
    const errors = errorsFor(
      makeDoc([], {
        enabled: "yes",
        packageWeightGrams: -1,
        zones: "not-an-array",
      }),
    );
    expect(hasError(errors, "document", "enabledBoolean")).toBe(true);
    expect(hasError(errors, "packageWeight", "packageWeight")).toBe(true);
    expect(hasError(errors, "document", "zonesList")).toBe(true);

    expect(
      hasError(
        errorsFor(makeDoc([], { packageWeightGrams: 1.5 })),
        "packageWeight",
        "packageWeight",
      ),
    ).toBe(true);

    const manyZones = Array.from(
      { length: SHIPPING_LIMITS.zones + 1 },
      (_, i) => zone({ name: `Zone ${i}`, countries: ["US"] }),
    );
    expect(
      hasError(errorsFor(makeDoc(manyZones)), "document", "maxZones"),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(makeDoc([], { enabled: true })),
        "document",
        "needZone",
      ),
    ).toBe(true);
    expect(errorsFor(makeDoc([], { enabled: false }))).toEqual([]);
  });

  it("validates zone names and duplicate names", () => {
    expect(
      hasError(errorsFor(makeDoc([zone({ name: "  " })])), "name", "nameZone"),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(makeDoc([zone({ name: "x".repeat(61) })])),
        "name",
        "zoneNameLength",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({ name: "US zone" }),
            zone({ name: " us zone ", countries: ["CA"] }),
          ]),
        ),
        "name",
        "zoneNameTaken",
      ),
    ).toBe(true);
  });

  it("validates countries, regions, catch-all placement, and duplicates", () => {
    const noCountries = errorsFor(makeDoc([zone({ countries: [] })]));
    expect(hasError(noCountries, "countries", "needDestination")).toBe(true);

    const nonArrayCountries = errorsFor(makeDoc([zone({ countries: "US" })]));
    expect(hasError(nonArrayCountries, "countries", "needDestination")).toBe(
      true,
    );

    const tooManyCountries = errorsFor(
      makeDoc([
        zone({
          countries: Array.from(
            { length: SHIPPING_LIMITS.countriesPerZone + 1 },
            () => "US",
          ),
        }),
      ]),
    );
    expect(hasError(tooManyCountries, "countries", "maxCountries")).toBe(true);

    const regionsNotList = errorsFor(makeDoc([zone({ regions: "CA" })]));
    expect(hasError(regionsNotList, "regions", "regionsList")).toBe(true);

    const regionalMultiCountry = errorsFor(
      makeDoc([zone({ countries: ["US", "CA"], regions: ["California"] })]),
    );
    expect(
      hasError(regionalMultiCountry, "regions", "regionSingleCountry"),
    ).toBe(true);

    const regionalCatchAll = errorsFor(
      makeDoc([zone({ countries: ["*"], regions: ["California"] })]),
    );
    expect(hasError(regionalCatchAll, "regions", "regionSingleCountry")).toBe(
      true,
    );

    const tooManyRegions = errorsFor(
      makeDoc([
        zone({
          regions: Array.from(
            { length: SHIPPING_LIMITS.regionsPerZone + 1 },
            (_, i) => `Region ${i}`,
          ),
        }),
      ]),
    );
    expect(hasError(tooManyRegions, "regions", "maxRegions")).toBe(true);

    const badRegions = errorsFor(
      makeDoc([
        zone({
          regions: ["  ", 42, "x".repeat(81), "New York", " new   york "],
        }),
      ]),
    );
    expect(
      errorsFor(makeDoc([zone({ regions: ["  "] })])).some((e) =>
        String(e.message).includes("regionName"),
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(makeDoc([zone({ regions: [42] })])),
        "regions",
        "regionName",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(makeDoc([zone({ regions: ["x".repeat(81)] })])),
        "regions",
        "regionNameLength",
      ),
    ).toBe(true);
    expect(hasError(badRegions, "regions", "regionTaken")).toBe(true);
    // Invalid non-string region never throws.
    expect(badRegions.length).toBeGreaterThan(0);

    const mixedRest = errorsFor(
      makeDoc([zone({ name: "Rest", countries: ["US", "*"] })]),
    );
    expect(hasError(mixedRest, "countries", "restOfWorldMixed")).toBe(true);

    const twoRest = errorsFor(
      makeDoc([
        zone({ name: "Rest 1", countries: ["*"] }),
        zone({ name: "Rest 2", countries: ["*"] }),
      ]),
    );
    expect(hasError(twoRest, "countries", "restOfWorldOnce")).toBe(true);

    const notLast = errorsFor(
      makeDoc([
        zone({ name: "Rest", countries: ["*"] }),
        zone({ name: "UK", countries: ["GB"] }),
      ]),
    );
    expect(hasError(notLast, "countries", "restOfWorldLast")).toBe(true);

    const invalidCountry = errorsFor(makeDoc([zone({ countries: ["ZZZ"] })]));
    expect(hasError(invalidCountry, "countries", "notCountryCode")).toBe(true);

    const duplicateCountry = errorsFor(
      makeDoc([
        zone({ name: "A", countries: ["US"] }),
        zone({ name: "B", countries: ["us"] }),
      ]),
    );
    expect(hasError(duplicateCountry, "countries", "countryTaken")).toBe(true);

    // A regional zone does not reserve the country from a country-wide fallback.
    const regionalFallback = errorsFor(
      makeDoc([
        zone({ name: "Regional", countries: ["US"], regions: ["California"] }),
        zone({ name: "Country", countries: ["US"] }),
      ]),
    );
    expect(hasError(regionalFallback, "countries", "countryTaken")).toBe(false);
  });

  it("validates rates, thresholds, free-shipping policies, and option caps", () => {
    expect(
      hasError(
        errorsFor(makeDoc([zone({ rates: "nope" })])),
        "document",
        "needRate",
      ),
    ).toBe(true);
    expect(
      errorsFor(makeDoc([zone({ rates: [] })])).some((e) =>
        String(e.message).includes("needRate"),
      ),
    ).toBe(true);

    expect(
      hasError(
        errorsFor(makeDoc([zone({ freeOverCents: 0 })])),
        "freeOver",
        "amountAboveZero",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(makeDoc([zone({ freeOverCents: -5 })])),
        "freeOver",
        "amountAboveZero",
      ),
    ).toBe(true);

    for (const invalidPolicy of [
      null,
      [],
      { maxWeightGrams: 0 },
      { maxWeightGrams: 1.5 },
    ]) {
      expect(
        hasError(
          errorsFor(makeDoc([zone({ freeShippingPolicy: invalidPolicy })])),
          "freeMaxWeight",
          "freeMaxWeight",
        ),
      ).toBe(true);
    }
    expect(
      hasError(
        errorsFor(
          makeDoc([zone({ freeShippingPolicy: { maxWeightGrams: 1000 } })]),
        ),
        "freeMaxWeight",
        "freeMaxWeightNeedsFreeOver",
      ),
    ).toBe(true);
    expect(
      errorsFor(
        makeDoc([
          zone({
            freeOverCents: 5000,
            freeShippingPolicy: { maxWeightGrams: 1000 },
          }),
        ]),
      ),
    ).toEqual([]);
    expect(
      errorsFor(
        makeDoc([
          zone({
            freeOverCents: 5000,
            freeShippingPolicy: { maxWeightGrams: null },
          }),
        ]),
      ),
    ).toEqual([]);

    const sixRates = Array.from({ length: 6 }, (_, i) => flat(`Rate ${i}`));
    expect(
      hasError(
        errorsFor(makeDoc([zone({ rates: sixRates })])),
        "document",
        "maxOptions",
      ),
    ).toBe(true);
    const fiveRatesWithFree = Array.from({ length: 5 }, (_, i) =>
      flat(`Rate ${i}`),
    );
    expect(
      hasError(
        errorsFor(
          makeDoc([zone({ rates: fiveRatesWithFree, freeOverCents: 5000 })]),
        ),
        "document",
        "maxOptionsWithFree",
      ),
    ).toBe(true);
  });
});

describe("validateShippingDocument rate rules", () => {
  it("validates labels including duplicates and the reserved free-shipping label", () => {
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                { label: "", pricing: { type: "flat", amountCents: 500 } },
              ],
            }),
          ]),
        ),
        "label",
        "nameRate",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                {
                  label: "x".repeat(61),
                  pricing: { type: "flat", amountCents: 500 },
                },
              ],
            }),
          ]),
        ),
        "label",
        "rateLabelLength",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [flat("Standard"), flat(" standard ")],
            }),
          ]),
        ),
        "label",
        "rateLabelTaken",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({ freeOverCents: 5000, rates: [flat(FREE_SHIPPING_LABEL)] }),
          ]),
        ),
        "label",
        "freeLabelReserved",
      ),
    ).toBe(true);
    expect(
      errorsFor(makeDoc([zone({ rates: [flat(FREE_SHIPPING_LABEL)] })])),
    ).toEqual([]);
  });

  it("validates flat, pickup, per-weight, and unknown pricing modes", () => {
    expect(
      hasError(
        errorsFor(makeDoc([zone({ rates: [flat("Bad", -1)] })])),
        "amount",
        "enterPrice",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                {
                  label: "Pickup",
                  pricing: { type: "pickup", amountCents: -1 },
                },
              ],
            }),
          ]),
        ),
        "amount",
        "enterPrice",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                {
                  label: "Per kg",
                  pricing: {
                    type: "per_weight",
                    baseCents: -1,
                    centsPerKg: -1,
                    maxCents: -1,
                  },
                },
              ],
            }),
          ]),
        ),
        "amount",
        "enterBaseFee",
      ),
    ).toBe(true);
    const perWeight = errorsFor(
      makeDoc([
        zone({
          rates: [
            {
              label: "Per kg",
              pricing: {
                type: "per_weight",
                baseCents: -1,
                centsPerKg: -1,
                maxCents: -1,
              },
            },
          ],
        }),
      ]),
    );
    expect(hasError(perWeight, "rate", "enterPerKg")).toBe(true);
    expect(hasError(perWeight, "max", "enterMaxPrice")).toBe(true);
    expect(
      errorsFor(
        makeDoc([
          zone({
            rates: [
              {
                label: "Per kg",
                pricing: {
                  type: "per_weight",
                  baseCents: 0,
                  centsPerKg: 100,
                  maxCents: null,
                },
              },
            ],
          }),
        ]),
      ),
    ).toEqual([]);

    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({ rates: [{ label: "Odd", pricing: { type: "magic" } }] }),
          ]),
        ),
        "amount",
        "choosePricing",
      ),
    ).toBe(true);
  });

  it("validates weight-band pricing and ordering", () => {
    const weightRate = (bands: unknown) => ({
      label: "By weight",
      pricing: { type: "weight", bands },
    });
    expect(
      hasError(
        errorsFor(makeDoc([zone({ rates: [weightRate("no")] })])),
        "bands",
        "needBand",
      ),
    ).toBe(true);
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                weightRate(
                  Array.from(
                    { length: SHIPPING_LIMITS.bandsPerRate + 1 },
                    () => ({ upToGrams: 100, amountCents: 100 }),
                  ),
                ),
              ],
            }),
          ]),
        ),
        "bands",
        "maxBands",
      ),
    ).toBe(true);

    const bands = [
      { upToGrams: 500, amountCents: 300 },
      { upToGrams: null, amountCents: 500 },
    ];
    expect(
      errorsFor(makeDoc([zone({ rates: [weightRate(bands)] })])).filter(
        (e) => e.field === "bands",
      ),
    ).toEqual([]);

    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                weightRate([
                  { upToGrams: 500, amountCents: -1 },
                  { upToGrams: null, amountCents: 100 },
                ]),
              ],
            }),
          ]),
        ),
        "amount",
        "enterPrice",
      ),
    ).toBe(true);

    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                weightRate([
                  { upToGrams: null, amountCents: 100 },
                  { upToGrams: 500, amountCents: 100 },
                ]),
              ],
            }),
          ]),
        ),
        "upTo",
        "lastBandOnly",
      ),
    ).toBe(true);
    expect(
      errorsFor(
        makeDoc([
          zone({
            rates: [weightRate([{ upToGrams: null, amountCents: 100 }])],
          }),
        ]),
      ),
    ).toEqual([]);

    for (const badUpTo of [0, -1, 1.5, Number.NaN]) {
      expect(
        hasError(
          errorsFor(
            makeDoc([
              zone({
                rates: [
                  weightRate([
                    { upToGrams: badUpTo, amountCents: 100 },
                    { upToGrams: null, amountCents: 100 },
                  ]),
                ],
              }),
            ]),
          ),
          "upTo",
          "weightAboveZero",
        ),
      ).toBe(true);
    }
    expect(
      hasError(
        errorsFor(
          makeDoc([
            zone({
              rates: [
                weightRate([
                  { upToGrams: 300, amountCents: 100 },
                  { upToGrams: 300, amountCents: 100 },
                ]),
              ],
            }),
          ]),
        ),
        "upTo",
        "bandOrder",
      ),
    ).toBe(true);
  });

  it("reports when a null zone object is passed through an untyped document", () => {
    const errors = errorsFor(makeDoc([null]));
    expect(errors.length).toBeGreaterThan(0);
    expect(
      errors.some(
        (e) => e.field === "document" && String(e.message).includes("needRate"),
      ),
    ).toBe(true);
  });
});

describe("parseRuntimeShippingConfig edge shapes", () => {
  it("rejects non-object JSON, unsupported schemas, and missing revisions", () => {
    for (const raw of ["null", "[]", '"str"', "123"]) {
      expect(parseRuntimeShippingConfig(raw, tr)).toMatchObject({
        status: "invalid",
        raw,
        error: "<adminSettings.shippingErrors.notObject>",
      });
    }
    for (const schema of [undefined, 0, "2", SHIPPING_SCHEMA_VERSION + 1]) {
      const result = parseRuntimeShippingConfig(
        JSON.stringify({ schema, revision: 1 }),
        tr,
      );
      expect(result).toMatchObject({
        status: "invalid",
        error: "<adminSettings.shippingErrors.unsupportedSchema>",
      });
    }
    for (const revision of [undefined, -1, 1.5, "1"]) {
      expect(
        parseRuntimeShippingConfig(
          JSON.stringify({ schema: SHIPPING_SCHEMA_VERSION, revision }),
          tr,
        ),
      ).toMatchObject({
        status: "invalid",
        error: "<adminSettings.shippingErrors.noRevision>",
      });
    }
  });

  it("validates schema-2+ structural fields and malformed zones/rates", () => {
    const base = {
      schema: SHIPPING_SCHEMA_VERSION,
      revision: 1,
      enabled: true,
      packageWeightGrams: 0,
      zones: [zone()],
    };
    expect(
      parseRuntimeShippingConfig(
        JSON.stringify({ ...base, enabled: "yes" }),
        tr,
      ),
    ).toMatchObject({
      status: "invalid",
      error: "<adminSettings.shippingErrors.noOnOff>",
    });
    expect(
      parseRuntimeShippingConfig(
        JSON.stringify({ ...base, packageWeightGrams: 1.5 }),
        tr,
      ),
    ).toMatchObject({
      status: "invalid",
      error: "<adminSettings.shippingErrors.badPackageWeight>",
    });
    expect(
      parseRuntimeShippingConfig(JSON.stringify({ ...base, zones: {} }), tr),
    ).toMatchObject({
      status: "invalid",
      error: "<adminSettings.shippingErrors.noZoneList>",
    });

    const badZones: unknown[] = [
      { ...zone(), name: 123 },
      { ...zone(), countries: "US" },
      { ...zone(), countries: [123] },
      { ...zone(), rates: "nope" },
      { ...zone(), regions: "CA" },
      { ...zone(), regions: [123] },
      { ...zone(), freeShippingPolicy: null },
      { ...zone(), freeShippingPolicy: [] },
      { ...zone(), freeShippingPolicy: { maxWeightGrams: "100" } },
      { ...zone(), freeOverCents: "500" },
    ];
    for (const badZone of badZones) {
      expect(
        parseRuntimeShippingConfig(
          JSON.stringify({ ...base, zones: [badZone] }),
          tr,
        ),
      ).toMatchObject({
        status: "invalid",
        error: "<adminSettings.shippingErrors.malformedZone>",
      });
    }
    for (const badRate of [
      { label: 123, pricing: { type: "flat", amountCents: 500 } },
      { label: "x", pricing: null },
    ]) {
      expect(
        parseRuntimeShippingConfig(
          JSON.stringify({ ...base, zones: [{ ...zone(), rates: [badRate] }] }),
          tr,
        ),
      ).toMatchObject({
        status: "invalid",
        error: "<adminSettings.shippingErrors.malformedRate>",
      });
    }
  });

  it("upgrades legacy schema-1 documents and rejects invalid legacy enabled flags", () => {
    const legacy = {
      schema: 1,
      revision: 0,
      enabled: true,
      zones: [
        {
          name: "US zone",
          countries: ["US"],
          rates: [{ label: "Legacy flat", amountCents: 500 }],
        },
      ],
    };
    const parsed = parseRuntimeShippingConfig(JSON.stringify(legacy), tr);
    expect(parsed).toMatchObject({ status: "valid" });
    if (parsed.status !== "valid") throw new Error("expected valid");
    expect(parsed.config.packageWeightGrams).toBe(0);
    expect(parsed.config.zones[0]).toMatchObject({
      name: "US zone",
      countries: ["US"],
      regions: [],
      freeOverCents: null,
      freeShippingPolicy: undefined,
      rates: [
        { label: "Legacy flat", pricing: { type: "flat", amountCents: 500 } },
      ],
    });

    expect(
      parseRuntimeShippingConfig(
        JSON.stringify({ schema: 1, revision: 1, enabled: "yes" }),
        tr,
      ),
    ).toMatchObject({
      status: "invalid",
      error: "<adminSettings.shippingErrors.noOnOff>",
    });

    // Malformed legacy zones normalize to defaults and fail validation cleanly.
    const weirdLegacy = parseRuntimeShippingConfig(
      JSON.stringify({
        schema: 1,
        revision: 1,
        enabled: false,
        zones: [
          {
            name: 123,
            countries: "US",
            rates: "nope",
            freeShippingPolicy: { maxWeightGrams: "100" },
          },
          {
            name: "Missing amount",
            countries: ["US"],
            rates: [{ label: "Bad" }],
            freeOverCents: "500",
            freeShippingPolicy: null,
          },
        ],
      }),
      tr,
    );
    expect(weirdLegacy.status).toBe("invalid");
    const disabledLegacy = parseRuntimeShippingConfig(
      JSON.stringify({ schema: 1, revision: 1, enabled: false }),
      tr,
    );
    expect(disabledLegacy).toMatchObject({ status: "valid" });
    if (disabledLegacy.status === "valid") {
      expect(disabledLegacy.config.zones).toEqual([]);
    }
  });
});

describe("documentToForm and migrationCandidate coverage", () => {
  const formDoc = (): RuntimeShippingConfig =>
    makeDoc(
      [
        zone({
          name: "US",
          countries: ["US"],
          regions: ["California"],
          freeOverCents: 5000,
          freeShippingPolicy: { maxWeightGrams: 1000 },
          rates: [
            flat("Flat", 500),
            { label: "Pickup", pricing: { type: "pickup", amountCents: 0 } },
            {
              label: "Per kg",
              pricing: {
                type: "per_weight",
                baseCents: 200,
                centsPerKg: 100,
                maxCents: 900,
              },
            },
            {
              label: "Per kg no cap",
              pricing: {
                type: "per_weight",
                baseCents: 300,
                centsPerKg: 150,
                maxCents: null,
              },
            },
            {
              label: "Bands",
              pricing: {
                type: "weight",
                bands: [
                  { upToGrams: 500, amountCents: 300 },
                  { upToGrams: null, amountCents: 600 },
                ],
              },
            },
          ],
        }),
      ],
      { packageWeightGrams: 250 },
    );

  it("renders every pricing mode, threshold, weight cap, and band into form values", () => {
    const model = documentToForm(formDoc(), "usd", "g", formatWeightValue);
    expect(model.packageWeightValue).toBe("250");
    const z = model.zones[0]!;
    expect(z).toMatchObject({
      name: "US",
      countries: ["US"],
      regions: ["California"],
      freeOverValue: "50",
      freeMaxWeightValue: "1000",
    });
    const byLabel = new Map(z.rates.map((r) => [r.label, r]));
    expect(byLabel.get("Flat")).toMatchObject({
      mode: "flat",
      amountValue: "5",
    });
    expect(byLabel.get("Pickup")).toMatchObject({
      mode: "pickup",
      amountValue: "0",
    });
    expect(byLabel.get("Per kg")).toMatchObject({
      mode: "per_weight",
      amountValue: "2",
      ratePerKgValue: "1",
      maxValue: "9",
    });
    expect(byLabel.get("Per kg no cap")).toMatchObject({
      mode: "per_weight",
      maxValue: "",
    });
    expect(byLabel.get("Bands")).toMatchObject({
      mode: "weight",
      amountValue: "",
    });
    expect(
      byLabel.get("Bands")?.bands.map((b) => [b.noMax, b.amountValue]),
    ).toEqual([
      [false, "3"],
      [true, "6"],
    ]);

    // Empty thresholds and zero package weight stay blank.
    const minimal = documentToForm(
      makeDoc(
        [
          zone({
            freeOverCents: null,
            freeShippingPolicy: { maxWeightGrams: null },
            rates: [flat()],
          }),
        ],
        { packageWeightGrams: 0 },
      ),
      "usd",
      "g",
      formatWeightValue,
    );
    expect(minimal.packageWeightValue).toBe("");
    expect(minimal.zones[0]).toMatchObject({
      freeOverValue: "",
      freeMaxWeightValue: "",
    });
  });

  it("builds migration candidates for legacy and typed rates, with and without thresholds", () => {
    const legacyConfig: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["US"],
          rates: [
            { label: "Legacy", amountCents: 500 },
            flat("Flat", 600),
            { label: "Pickup", pricing: { type: "pickup", amountCents: 0 } },
            {
              label: "Per kg",
              pricing: {
                type: "per_weight",
                baseCents: 200,
                centsPerKg: 100,
                maxCents: 900,
              },
            },
            {
              label: "Per kg open",
              pricing: {
                type: "per_weight",
                baseCents: 300,
                centsPerKg: 150,
                maxCents: null,
              },
            },
            {
              label: "Bands",
              pricing: {
                type: "weight",
                bands: [
                  { upToGrams: 500, amountCents: 300 },
                  { upToGrams: null, amountCents: 600 },
                ],
              },
            },
          ],
          freeOverCents: 5000,
          freeShippingPolicy: { maxWeightGrams: 1000 },
        },
        {
          name: "Rest",
          countries: ["*"],
          rates: [],
          freeOverCents: null,
        },
      ],
    } as never as ShippingConfig;

    const model = migrationCandidate(
      legacyConfig,
      false,
      "usd",
      "g",
      formatWeightValue,
      tr,
    );
    expect(model.enabled).toBe(false);
    const first = model.zones[0]!;
    expect(first.name).toBe("United States");
    expect(first.freeOverValue).toBe("50");
    expect(first.freeMaxWeightValue).toBe("1000");
    const byLabel = new Map(first.rates.map((r) => [r.label, r]));
    expect(byLabel.get("Legacy")).toMatchObject({
      mode: "flat",
      amountValue: "5",
    });
    expect(byLabel.get("Per kg")).toMatchObject({
      mode: "per_weight",
      amountValue: "2",
      ratePerKgValue: "1",
      maxValue: "9",
    });
    expect(byLabel.get("Per kg open")?.maxValue).toBe("");
    expect(byLabel.get("Bands")?.bands.map((b) => b.noMax)).toEqual([
      false,
      true,
    ]);

    const second = model.zones[1]!;
    expect(second.name).toBe("Rest");
    expect(second.freeOverValue).toBe("");
    expect(second.freeMaxWeightValue).toBe("");

    const nullPolicyConfig = {
      enabled: true,
      zones: [
        {
          name: "US",
          countries: ["US"],
          rates: [flat("Flat", 500)],
          freeOverCents: null,
          freeShippingPolicy: { maxWeightGrams: null },
        },
      ],
    } as never as ShippingConfig;
    const nullPolicyModel = migrationCandidate(
      nullPolicyConfig,
      true,
      "usd",
      "g",
      formatWeightValue,
      tr,
    );
    expect(nullPolicyModel.enabled).toBe(true);
    expect(nullPolicyModel.zones[0]?.freeMaxWeightValue).toBe("");
  });
});

describe("parseShippingForm edge branches", () => {
  function form(entries: Array<[string, string]>) {
    const map = new Map<string, string[]>();
    for (const [key, value] of entries) {
      const list = map.get(key) ?? [];
      list.push(value);
      map.set(key, list);
    }
    return {
      get: (name: string) => map.get(name)?.[0] ?? null,
      getAll: (name: string) => map.get(name) ?? [],
    };
  }

  it("collects package weight, free-over, free-max-weight, and region errors", () => {
    const result = parseShippingForm(
      form([
        ["revision", "nope"],
        ["package_weight", "-5"],
        ["zone_order", "z1,z1"],
        ["zone[z1][name]", "US"],
        ["zone[z1][countries][]", "us"],
        ["zone[z1][free_over]", "-1"],
        ["zone[z1][free_max_weight]", "0"],
        ["zone[z1][regions]", "New York\nNew   York, ,"],
        ["zone[z1][rate_order]", "r1"],
        ["zone[z1][rate][r1][label]", ""],
        ["zone[z1][rate][r1][mode]", "flat"],
        ["zone[z1][rate][r1][amount]", "abc"],
      ]),
      { currency: "usd", unit: "g" },
      tr,
    );
    expect(result.revision).toBe(0);
    expect(result.document.packageWeightGrams).toBe(0);
    expect(result.document.zones[0]?.freeOverCents).toBeNull();
    expect(result.document.zones[0]?.freeShippingPolicy).toEqual({
      maxWeightGrams: Number.NaN,
    });
    expect(result.document.zones[0]?.regions).toEqual(["New York"]);
    expect(result.errors.some((e) => e.field === "packageWeight")).toBe(true);
    expect(result.errors.some((e) => e.field === "freeOver")).toBe(true);
    expect(result.errors.some((e) => e.field === "freeMaxWeight")).toBe(true);
    expect(result.errors.some((e) => e.field === "label")).toBe(true);
  });

  it("parses all rate modes and band variants into the document", () => {
    const result = parseShippingForm(
      form([
        ["revision", "3"],
        ["enabled", "1"],
        ["package_weight", "250"],
        ["zone_order", "z1"],
        ["zone[z1][name]", "US"],
        ["zone[z1][countries][]", "us"],
        ["zone[z1][free_over]", "50"],
        ["zone[z1][free_max_weight]", "1000"],
        ["zone[z1][rate_order]", "r_flat,r_pickup,r_weight,r_perkg"],
        ["zone[z1][rate][r_flat][label]", "Flat"],
        ["zone[z1][rate][r_flat][mode]", "flat"],
        ["zone[z1][rate][r_flat][amount]", "5"],
        ["zone[z1][rate][r_pickup][label]", "Pickup"],
        ["zone[z1][rate][r_pickup][mode]", "pickup"],
        ["zone[z1][rate][r_pickup][amount]", "0"],
        ["zone[z1][rate][r_weight][label]", "Bands"],
        ["zone[z1][rate][r_weight][mode]", "weight"],
        ["zone[z1][rate][r_weight][band_order]", "b1,b2"],
        ["zone[z1][rate][r_weight][band][b1][up_to]", "500"],
        ["zone[z1][rate][r_weight][band][b1][amount]", "3"],
        ["zone[z1][rate][r_weight][band][b2][no_max]", "1"],
        ["zone[z1][rate][r_weight][band][b2][amount]", "6"],
        ["zone[z1][rate][r_perkg][label]", "Per kg"],
        ["zone[z1][rate][r_perkg][mode]", "per_weight"],
        ["zone[z1][rate][r_perkg][amount]", "2"],
        ["zone[z1][rate][r_perkg][rate_per_kg]", "1"],
        ["zone[z1][rate][r_perkg][max]", "9"],
      ]),
      { currency: "usd", unit: "g" },
      tr,
    );
    expect(result.revision).toBe(3);
    expect(result.model.enabled).toBe(true);
    expect(result.document.packageWeightGrams).toBe(250);
    expect(result.document.zones[0]).toMatchObject({
      name: "US",
      countries: ["US"],
      freeOverCents: 5000,
      freeShippingPolicy: { maxWeightGrams: 1000 },
    });
    expect(result.document.zones[0]).not.toHaveProperty("regions");
    expect(result.document.zones[0]?.rates.map((r) => r.pricing)).toEqual([
      { type: "flat", amountCents: 500 },
      { type: "pickup", amountCents: 0 },
      {
        type: "weight",
        bands: [
          { upToGrams: 500, amountCents: 300 },
          { upToGrams: null, amountCents: 600 },
        ],
      },
      { type: "per_weight", baseCents: 200, centsPerKg: 100, maxCents: 900 },
    ]);
    expect(result.errors).toEqual([]);
  });

  it("reports band, per-kg, max, and free-max-weight parse failures without inventing values", () => {
    const result = parseShippingForm(
      form([
        ["zone_order", "z1"],
        ["zone[z1][name]", "US"],
        ["zone[z1][countries][]", "US"],
        ["zone[z1][free_over]", "50"],
        ["zone[z1][free_max_weight]", "-1"],
        ["zone[z1][rate_order]", "r1"],
        ["zone[z1][rate][r1][label]", "Bad"],
        ["zone[z1][rate][r1][mode]", "per_weight"],
        ["zone[z1][rate][r1][amount]", ""],
        ["zone[z1][rate][r1][rate_per_kg]", "-2"],
        ["zone[z1][rate][r1][max]", "-3"],
      ]),
      { currency: "usd", unit: "g" },
      tr,
    );
    expect(result.document.zones[0]?.freeShippingPolicy).toEqual({
      maxWeightGrams: Number.NaN,
    });
    expect(result.document.zones[0]?.rates[0]?.pricing).toMatchObject({
      type: "per_weight",
      baseCents: Number.NaN,
      centsPerKg: Number.NaN,
      maxCents: Number.NaN,
    });
    expect(result.errors.some((e) => e.field === "freeMaxWeight")).toBe(true);
    expect(result.errors.some((e) => e.field === "amount")).toBe(true);
    expect(result.errors.some((e) => e.field === "rate")).toBe(true);
    expect(result.errors.some((e) => e.field === "max")).toBe(true);

    const blankAndZero = parseShippingForm(
      form([
        ["zone_order", "z1"],
        ["zone[z1][name]", "US"],
        ["zone[z1][countries][]", "US"],
        ["zone[z1][free_over]", "not-a-number"],
        ["zone[z1][rate_order]", "r1"],
        ["zone[z1][rate][r1][label]", "Bands"],
        ["zone[z1][rate][r1][mode]", "weight"],
        ["zone[z1][rate][r1][band_order]", "b1,b2"],
        ["zone[z1][rate][r1][band][b1][up_to]", ""],
        ["zone[z1][rate][r1][band][b1][amount]", "-1"],
        ["zone[z1][rate][r1][band][b2][up_to]", "-1"],
        ["zone[z1][rate][r1][band][b2][no_max]", "1"],
        ["zone[z1][rate][r1][band][b2][amount]", "bad"],
      ]),
      { currency: "usd", unit: "g" },
      tr,
    );
    expect(blankAndZero.errors.some((e) => e.field === "freeOver")).toBe(true);
    expect(blankAndZero.errors.some((e) => e.field === "upTo")).toBe(true);
    expect(blankAndZero.document.zones[0]?.rates[0]?.pricing).toMatchObject({
      type: "weight",
      bands: [
        { upToGrams: Number.NaN, amountCents: Number.NaN },
        { upToGrams: null, amountCents: Number.NaN },
      ],
    });
  });

  it("treats whitespace-only package and free-shipping weights as absent", () => {
    const result = parseShippingForm(
      form([
        ["package_weight", " "],
        ["zone_order", "z1"],
        ["zone[z1][name]", "US"],
        ["zone[z1][countries][]", "US"],
        ["zone[z1][free_over]", "50"],
        ["zone[z1][free_max_weight]", " "],
        ["zone[z1][rate_order]", "r1"],
        ["zone[z1][rate][r1][label]", "Flat"],
        ["zone[z1][rate][r1][mode]", "flat"],
        ["zone[z1][rate][r1][amount]", "5"],
      ]),
      { currency: "usd", unit: "g" },
      tr,
    );
    expect(result.document.packageWeightGrams).toBe(0);
    expect(result.document.zones[0]?.freeShippingPolicy).toBeUndefined();
    expect(result.errors).toEqual([]);
  });
});

describe("remaining shipping validation and save branch edges", () => {
  it("handles null rates, empty-country regions, non-string legacy labels, and typed build-time rates", () => {
    const nullRate = errorsFor(makeDoc([zone({ rates: [null] })]));
    expect(nullRate.some((e) => e.field === "label")).toBe(true);

    const regionalEmptyCountry = errorsFor(
      makeDoc([zone({ countries: [], regions: ["New York"] })]),
    );
    expect(regionalEmptyCountry.length).toBeGreaterThan(0);

    const legacyBadLabel = parseRuntimeShippingConfig(
      JSON.stringify({
        schema: 1,
        revision: 1,
        enabled: true,
        zones: [
          {
            name: "US",
            countries: ["US"],
            rates: [{ label: 123, amountCents: 100 }],
          },
        ],
      }),
      tr,
    );
    expect(legacyBadLabel.status).toBe("invalid");

    const typedBuildTime: ShippingConfig = {
      enabled: true,
      zones: [
        {
          countries: ["US"],
          rates: [
            {
              label: "Typed",
              pricing: { type: "flat", amountCents: 500 },
            },
          ],
          freeOverCents: null,
        },
      ],
    };
    expect(validateBuildTimeShipping(typedBuildTime, tr)).toBeNull();
  });

  it("keeps the original reason when an admin issue reparses as valid", () => {
    const issue = { source: "admin" as const, reason: "original reason" };
    expect(
      localizedShippingIssue(
        issue,
        {
          status: "invalid",
          raw: JSON.stringify(makeDoc()),
          error: "stale parse error",
        } as never,
        { enabled: true, zones: [] },
        tr,
      ),
    ).toBe("original reason");
  });

  it("renders empty-currency amounts and falls back when Intl reports no fraction digits", () => {
    const sample = makeDoc(
      [
        zone({
          freeOverCents: 5000,
          rates: [flat("Flat", 500)],
        }),
      ],
      { packageWeightGrams: 0 },
    );
    const emptyCurrency = documentToForm(sample, "", "g", formatWeightValue);
    expect(emptyCurrency.zones[0]?.freeOverValue).toBe("50");
    expect(emptyCurrency.zones[0]?.rates[0]?.amountValue).toBe("5");

    const spy = vi
      .spyOn(Intl.NumberFormat.prototype, "resolvedOptions")
      .mockReturnValue({} as Intl.ResolvedNumberFormatOptions);
    try {
      const fallback = documentToForm(sample, "usd", "g", formatWeightValue);
      expect(fallback.zones[0]?.freeOverValue).toBe("50");
      expect(fallback.zones[0]?.rates[0]?.amountValue).toBe("5");
    } finally {
      spy.mockRestore();
    }
  });

  function oversizedFields() {
    const pad = (prefix: string, n: number) =>
      (prefix + "é".repeat(n)).slice(0, n);
    return {
      enabled: true,
      packageWeightGrams: 0,
      zones: Array.from({ length: SHIPPING_LIMITS.zones }, (_, z) => ({
        name: pad(`Zone ${z} `, 60),
        countries: ["US"],
        regions: Array.from(
          { length: SHIPPING_LIMITS.regionsPerZone },
          (_, r) => pad(`Z${z}R${r} `, 80),
        ),
        rates: Array.from({ length: 5 }, (_, r) => ({
          label: pad(`Rate ${r} `, 60),
          pricing: { type: "flat" as const, amountCents: 500 },
        })),
        freeOverCents: null,
      })),
    };
  }

  it("rejects oversized documents on save and replace, and reports replace conflicts", async () => {
    const fields = {
      enabled: true,
      packageWeightGrams: 0,
      zones: [zone()],
    } as never;
    const huge = oversizedFields() as never;

    const fake = createFakeD1();
    await expect(saveRuntimeShippingConfig(fake.db, 0, huge)).resolves.toEqual({
      ok: false,
      reason: "too_large",
    });
    const raw = "{ broken";
    await fake.db
      .prepare("INSERT INTO settings (key, value) VALUES (?, ?)")
      .bind(SHIPPING_CONFIG_KEY, raw)
      .run();
    const fingerprint = await fingerprintRawConfig(raw);
    await expect(
      replaceInvalidShippingConfig(fake.db, fingerprint, huge),
    ).resolves.toEqual({ ok: false, reason: "too_large" });
    fake.close();

    const conflictStmt = (sql: string) => {
      const shape = {
        bind: () => shape,
        async first() {
          return sql.includes("SELECT value FROM settings")
            ? { value: raw }
            : null;
        },
      };
      return shape;
    };
    const db = { prepare: conflictStmt } as never as Parameters<
      typeof replaceInvalidShippingConfig
    >[0];
    await expect(
      replaceInvalidShippingConfig(db, fingerprint, fields),
    ).resolves.toEqual({ ok: false, reason: "conflict" });
  });
});
