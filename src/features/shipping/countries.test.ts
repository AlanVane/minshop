import { describe, it, expect } from "vitest";
import {
  CATCH_ALL,
  COUNTRY_CODES,
  countryName,
  countryOptions,
  isCountryCode,
} from "./countries";

describe("COUNTRY_CODES", () => {
  it("is frozen, uppercase, and ISO alpha-2 shaped", () => {
    expect(Object.isFrozen(COUNTRY_CODES)).toBe(true);
    expect(COUNTRY_CODES).toContain("GB");
    expect(COUNTRY_CODES).toContain("US");
    for (const code of COUNTRY_CODES) {
      expect(code).toMatch(/^[A-Z]{2}$/);
    }
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
  });
});

describe("isCountryCode", () => {
  it("accepts assigned codes in any casing", () => {
    expect(isCountryCode("GB")).toBe(true);
    expect(isCountryCode("gb")).toBe(true);
    expect(isCountryCode("Gb")).toBe(true);
  });
  it("rejects unknown codes and the catch-all marker", () => {
    expect(isCountryCode("XX")).toBe(false);
    expect(isCountryCode(CATCH_ALL)).toBe(false);
    expect(isCountryCode("")).toBe(false);
    expect(isCountryCode("GBR")).toBe(false);
  });
  it("rejects non-strings", () => {
    expect(isCountryCode(42)).toBe(false);
    expect(isCountryCode(null)).toBe(false);
    expect(isCountryCode(undefined)).toBe(false);
    expect(isCountryCode(["GB"])).toBe(false);
  });
});

describe("countryName", () => {
  it("returns localized names and uppercases its input", () => {
    expect(countryName("gb")).toBe("United Kingdom");
    expect(countryName("GB")).toBe("United Kingdom");
    expect(countryName("de")).toBe("Germany");
  });
  it("renders a code with no name as ICU's placeholder, never throwing", () => {
    // Intl.DisplayNames answers undefined for unknown codes; an unrecognized
    // locale tag falls back to the runtime's default locale. Pin an explicit
    // locale for asserts so the result does not depend on the host's locale.
    expect(countryName("ZZ", "en")).toBe("Unknown Region");
    expect(countryName("zz", "zh-CN")).toBe("未知地区");
    expect(countryName("zz", "qq")).toBeTruthy();
  });
});

describe("countryOptions", () => {
  it("covers every code exactly once, sorted by name", () => {
    const options = countryOptions("en");
    expect(options).toHaveLength(COUNTRY_CODES.length);
    expect(new Set(options.map((o) => o.code)).size).toBe(COUNTRY_CODES.length);
    const names = options.map((o) => o.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en")));
    expect(names).toContain("Zimbabwe");
  });
  it("uses names in the requested locale", () => {
    const options = countryOptions("de");
    expect(options).toContainEqual({
      code: "GB",
      name: "Vereinigtes Königreich",
    });
  });
});
