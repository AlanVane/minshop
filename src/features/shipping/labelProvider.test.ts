import { describe, it, expect } from "vitest";
import {
  labelReference,
  defaultCarrierCodeFor,
  distanceUnitFor,
  parseDimension,
  parseParcelForm,
} from "./labelProvider";

describe("labelReference", () => {
  it("returns the bare order id when there is no shipment", () => {
    expect(labelReference("ord_abc123")).toBe("ord_abc123");
    expect(labelReference("ord_abc123", null)).toBe("ord_abc123");
    expect(labelReference("ord_abc123", undefined)).toBe("ord_abc123");
  });
  it("returns the bare shipment id when there is no order", () => {
    expect(labelReference(null, "pkg_abc123")).toBe("pkg_abc123");
    expect(labelReference(undefined, "pkg_abc123")).toBe("pkg_abc123");
  });
  it("concatenates both, order first", () => {
    expect(labelReference("ord_abc123", "pkg_abc123")).toBe(
      "ord_abc123 / pkg_abc123",
    );
  });
  it("trims whitespace around each part", () => {
    expect(labelReference("  ord_abc123  ", "  pkg_abc123  ")).toBe(
      "ord_abc123 / pkg_abc123",
    );
    expect(labelReference("  ord_abc123  ")).toBe("ord_abc123");
  });
  it("treats whitespace-only as empty", () => {
    expect(labelReference("   ", "pkg_abc123")).toBe("pkg_abc123");
    expect(labelReference("ord_abc123", "   ")).toBe("ord_abc123");
    expect(labelReference("   ", "   ")).toBeNull();
    expect(labelReference(null, null)).toBeNull();
    expect(labelReference(undefined, undefined)).toBeNull();
    expect(labelReference()).toBeNull();
  });
});

describe("defaultCarrierCodeFor", () => {
  it("maps known carriers case-insensitively", () => {
    expect(defaultCarrierCodeFor("Royal Mail")).toBe("royal_mail");
    expect(defaultCarrierCodeFor("ROYAL MAIL")).toBe("royal_mail");
    expect(defaultCarrierCodeFor("DPD")).toBe("dpd");
    expect(defaultCarrierCodeFor("Evri")).toBe("evri");
    expect(defaultCarrierCodeFor("Hermes")).toBe("evri");
    expect(defaultCarrierCodeFor("Evri (formerly Hermes)")).toBe("evri");
    expect(defaultCarrierCodeFor("USPS")).toBe("usps");
    expect(defaultCarrierCodeFor("UPS")).toBe("ups");
    expect(defaultCarrierCodeFor("Fedex")).toBe("fedex");
    expect(defaultCarrierCodeFor("DHL")).toBe("dhl");
    expect(defaultCarrierCodeFor("TNT")).toBe("tnt");
  });
  it('returns "other" for unknown carriers', () => {
    expect(defaultCarrierCodeFor("Some Local Courier")).toBe("other");
    expect(defaultCarrierCodeFor("")).toBe("other");
  });
});

describe("distanceUnitFor", () => {
  it("uses imperial rulers for imperial weight units", () => {
    expect(distanceUnitFor("lb")).toBe("in");
    expect(distanceUnitFor("oz")).toBe("in");
    expect(distanceUnitFor("g")).toBe("cm");
    expect(distanceUnitFor("kg")).toBe("cm");
  });
});

describe("parseDimension", () => {
  it("accepts positive finite values up to 1000", () => {
    expect(parseDimension("10")).toBe(10);
    expect(parseDimension("  2.5  ")).toBe(2.5);
    expect(parseDimension("1000")).toBe(1000);
  });
  it("rejects zero, negatives, non-numbers, and over-limit values", () => {
    expect(parseDimension("0")).toBeNull();
    expect(parseDimension("-1")).toBeNull();
    expect(parseDimension("")).toBeNull();
    expect(parseDimension("heavy")).toBeNull();
    expect(parseDimension("1e3")).toBe(1000); // Number('1e3') is finite and ≤ 1000
    expect(parseDimension("1000.1")).toBeNull();
    expect(parseDimension("NaN")).toBeNull();
  });
});

describe("parseParcelForm", () => {
  const fields = { length: "10", width: "20", height: "5", weight: "500" };

  it("parses valid dimensions and weight", () => {
    expect(parseParcelForm(fields, "g")).toEqual({
      parcel: { length: 10, width: 20, height: 5, weightGrams: 500 },
    });
  });
  it("converts weight through the store unit", () => {
    expect(
      parseParcelForm({ ...fields, weight: "2.4" }, "kg").parcel?.weightGrams,
    ).toBe(2400);
    expect(
      parseParcelForm({ ...fields, weight: "16" }, "oz").parcel?.weightGrams,
    ).toBe(454);
  });
  it("accepts decimal dimensions", () => {
    expect(
      parseParcelForm(
        { ...fields, length: "2.5", width: "3.5", height: "1.25" },
        "g",
      ).parcel,
    ).toEqual({ length: 2.5, width: 3.5, height: 1.25, weightGrams: 500 });
  });
  it("reports the dimensions error when any dimension is invalid", () => {
    for (const bad of ["0", "-1", "", "heavy"]) {
      expect(parseParcelForm({ ...fields, length: bad }, "g")).toEqual({
        error:
          "Enter the parcel’s length, width, and height as positive numbers.",
      });
    }
  });
  it("reports the weight error when the weight is invalid", () => {
    expect(parseParcelForm({ ...fields, weight: "" }, "g")).toEqual({
      error: "Enter the packed parcel weight as a positive number.",
    });
    expect(parseParcelForm({ ...fields, weight: "heavy" }, "g")).toEqual({
      error: "Enter the packed parcel weight as a positive number.",
    });
    expect(parseParcelForm({ ...fields, weight: "-5" }, "g")).toEqual({
      error: "Enter the packed parcel weight as a positive number.",
    });
    expect(parseParcelForm({ ...fields, weight: "0.5" }, "g")).toEqual({
      error: "Enter the packed parcel weight as a positive number.",
    });
  });
});
