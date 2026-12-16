import { describe, expect, it } from "vitest";
import type { I18n } from "../../i18n/core";
import type { MenuItem, MenuTargetType } from "./db";
import { targetTypeLabel, unavailableReason } from "./admin";

const i18n = {
  t: (key: string) => `<${key}>`,
  th: (key: string) => `<${key}>`,
  intl: undefined,
} as unknown as I18n;

function item(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    id: 1,
    publicId: "nav_aaaaaaaaaa",
    location: "header",
    targetType: "page",
    targetId: 5,
    position: 0,
    label: null,
    text: "About",
    targetName: "About",
    href: "/pages/about",
    available: true,
    targetExists: true,
    ...overrides,
  };
}

describe("unavailableReason", () => {
  it("returns null for an available item", () => {
    expect(unavailableReason(item({ available: true }), i18n)).toBeNull();
  });

  it("reports a missing target before checking the target type or label", () => {
    expect(
      unavailableReason(
        item({
          available: false,
          targetExists: false,
          targetType: "page",
          label: "Custom label survives",
        }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
  });

  it("reports draft pages", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "page" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.pageDraft>");
  });

  it("reports inactive products", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "product" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.productInactive>");
  });

  it("reports a deleted category as missing", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: false, targetType: "category" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "category" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.targetMissing>");
  });

  it("falls back to the generic unavailable copy for unknown/singleton types", () => {
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "home" }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.unavailable>");
    expect(
      unavailableReason(
        item({
          available: false,
          targetExists: true,
          targetType: "mystery" as MenuTargetType,
        }),
        i18n,
      ),
    ).toBe("<adminContent.navigation.unavailable>");
  });

  it("defaults to the English catalog", () => {
    expect(unavailableReason(item({ available: true }))).toBeNull();
    expect(
      unavailableReason(
        item({ available: false, targetExists: true, targetType: "page" }),
      ),
    ).toBe("Draft — hidden on the storefront");
  });
});

describe("targetTypeLabel", () => {
  it.each([
    ["home", "adminContent.navigation.typeHome"],
    ["catalog", "adminContent.navigation.typeCatalog"],
    ["page", "adminContent.navigation.typePage"],
    ["product", "adminContent.navigation.typeProduct"],
    ["category", "adminContent.navigation.typeCategory"],
  ] as Array<[MenuTargetType, string]>)("translates %s", (type, key) => {
    expect(targetTypeLabel(type, i18n)).toBe(`<${key}>`);
    expect(targetTypeLabel(type)).toBeTruthy();
  });
});
