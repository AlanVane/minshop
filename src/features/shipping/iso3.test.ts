import { describe, expect, it } from "vitest";
import { COUNTRY_CODES } from "./countries";
import { ISO2_TO_ISO3, toIso3 } from "./iso3";

describe("ISO2_TO_ISO3", () => {
  it("covers every country code the store accepts, with a unique alpha-3", () => {
    const values = new Set<string>();
    for (const code of COUNTRY_CODES) {
      const iso3 = ISO2_TO_ISO3[code];
      expect(iso3, code).toMatch(/^[A-Z]{3}$/);
      values.add(iso3);
    }
    expect(values.size).toBe(COUNTRY_CODES.length);
  });

  it("maps known origins and passes a known alpha-3 through", () => {
    expect(toIso3("GB")).toBe("GBR");
    expect(toIso3("us")).toBe("USA");
    expect(toIso3(" GBR ")).toBe("GBR");
  });

  it("returns null for an unknown or malformed code instead of inventing one", () => {
    expect(toIso3("")).toBeNull();
    expect(toIso3(null)).toBeNull();
    expect(toIso3(undefined)).toBeNull();
    expect(toIso3("ZZ")).toBeNull();
    expect(toIso3("ZZZ")).toBeNull();
    expect(toIso3("12")).toBeNull();
  });
});
