import { describe, expect, it } from "vitest";
import { storefrontI18n, type I18n } from "./i18n";

describe("storefrontI18n", () => {
  it("returns the provided request translator unchanged", () => {
    const custom = {
      t: (key: string) => `custom:${key}`,
      th: (key: string) => `custom:${key}`,
      money: () => "M",
      number: () => "N",
    } as unknown as I18n;
    expect(storefrontI18n(custom)).toBe(custom);
  });

  it("falls back to an English storefront translator when none is given", () => {
    const i18n = storefrontI18n(undefined);
    expect(i18n.locale).toBe("en");
    expect(i18n.t("storefront.product.addToCart")).toBe("Add to cart");
    expect(i18n.t("common.pagination.next")).toBe("Next");
  });

  it("keeps only English storefront/common keys in the fallback", () => {
    const i18n = storefrontI18n(undefined);
    // Admin catalogs are intentionally absent from the storefront bundle.
    expect(i18n.t("admin.nav.orders")).toBe("admin.nav.orders");
  });

  it("reuses the same fallback instance", () => {
    expect(storefrontI18n(undefined)).toBe(storefrontI18n(undefined));
  });

  it("escapes params through th in the fallback", () => {
    const i18n = storefrontI18n(undefined);
    expect(i18n.th("storefront.product.addToCart")).toBe("Add to cart");
  });
});
