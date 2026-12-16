import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ShippingConfig } from "./calculator";
import type { StoreSettings } from "../settings/db";

const enabled = vi.hoisted(() => ({ methods: ["stripe"] as string[] }));
vi.mock("../payments", () => ({
  enabledMethods: () => enabled.methods,
}));

const { stripeDestination } = await import("./destination");

function cfg(zones: string[][], enabledShipping = true): ShippingConfig {
  return {
    enabled: enabledShipping,
    zones: zones.map((countries) => ({
      countries,
      rates: [
        { label: "Standard", priceCents: 400, pricing: { type: "flat" } },
      ],
      freeOverCents: null,
    })),
  } as unknown as ShippingConfig;
}

const settings = {} as StoreSettings;

beforeEach(() => {
  enabled.methods = ["stripe"];
});

describe("stripeDestination", () => {
  it("is empty when shipping is disabled", () => {
    const d = stripeDestination(settings, cfg([["GB"]], false), true);
    expect(d.countries).toEqual([]);
    expect(d.defaultCountry).toBeNull();
    expect(d.showSelect).toBe(false);
    expect(d.hiddenOnly).toBe(false);
  });

  it("is empty when the order needs no shipping", () => {
    expect(stripeDestination(settings, cfg([["GB"]]), false).countries).toEqual(
      [],
    );
  });

  it("is empty when Stripe is disabled or unconfigured", () => {
    enabled.methods = ["demo"];
    expect(stripeDestination(settings, cfg([["GB"]]), true).countries).toEqual(
      [],
    );
    enabled.methods = ["stripe"];
    expect(stripeDestination(null, cfg([["GB"]]), true).countries).toEqual([]);
  });

  it("renders a hidden field for a single supported country", () => {
    const d = stripeDestination(settings, cfg([["GB"]]), true);
    expect(d.countries).toEqual(["GB"]);
    expect(d.hiddenOnly).toBe(true);
    expect(d.showSelect).toBe(false);
  });

  it("renders a select for multiple countries", () => {
    const d = stripeDestination(settings, cfg([["GB", "US", "CA"]]), true);
    expect(d.countries).toEqual(["CA", "GB", "US"]); // Canada, United Kingdom, United States
    expect(d.showSelect).toBe(true);
    expect(d.hiddenOnly).toBe(false);
  });

  it("filters out countries Stripe cannot collect an address for", () => {
    const d = stripeDestination(settings, cfg([["GB", "CU", "KP"]]), true);
    expect(d.countries).toEqual(["GB"]);
    expect(stripeDestination(settings, cfg([["CU"]]), true).countries).toEqual(
      [],
    );
  });

  it("expands a catch-all zone to Stripe-supported countries", () => {
    const d = stripeDestination(settings, cfg([["*"]]), true);
    expect(d.countries.length).toBeGreaterThan(200);
    expect(d.countries).toContain("US");
    expect(d.countries).toContain("GB");
    expect(d.countries).not.toContain("CU");
    expect(d.countries).not.toContain("KP");
  });

  it("seeds defaultCountry from a shippable GeoIP hit, else the first choice", () => {
    const multi = cfg([["US", "GB"]]);
    expect(stripeDestination(settings, multi, true, "gb").defaultCountry).toBe(
      "GB",
    );
    expect(stripeDestination(settings, multi, true, "CA").defaultCountry).toBe(
      "GB",
    );
    expect(
      stripeDestination(settings, multi, true, "not-a-code").defaultCountry,
    ).toBe("GB");
    expect(stripeDestination(settings, multi, true, null).defaultCountry).toBe(
      "GB",
    );
  });

  it('formats labels as "Name (CC)"', () => {
    const d = stripeDestination(settings, cfg([["GB"]]), true);
    expect(d.label("GB")).toBe("United Kingdom (GB)");
  });
});
