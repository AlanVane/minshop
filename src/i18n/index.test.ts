import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AstroCookies } from "astro";

const state = vi.hoisted(() => ({
  config: { locale: "en", adminLocale: undefined as string | undefined },
}));

vi.mock("../config", () => ({
  getConfig: () => state.config,
}));

import {
  ADMIN_LOCALE_COOKIE,
  adminLocale,
  isAdminPath,
  requestI18n,
  storeI18n,
  storeLocale,
} from "./index";

const cookies = (values: Record<string, string>) => {
  const reads: string[] = [];
  const c = {
    get(name: string) {
      reads.push(name);
      return values[name] === undefined ? undefined : { value: values[name] };
    },
  } as unknown as AstroCookies;
  return { cookies: c, reads };
};

beforeEach(() => {
  state.config = { locale: "en", adminLocale: undefined };
});

describe("isAdminPath", () => {
  it("matches the admin root, nested pages, and admin APIs", () => {
    expect(isAdminPath("/admin")).toBe(true);
    expect(isAdminPath("/admin/")).toBe(true);
    expect(isAdminPath("/admin/products")).toBe(true);
    expect(isAdminPath("/api/admin")).toBe(true);
    expect(isAdminPath("/api/admin/products")).toBe(true);
  });

  it("does not match storefront paths or lookalike prefixes", () => {
    expect(isAdminPath("/")).toBe(false);
    expect(isAdminPath("/products")).toBe(false);
    expect(isAdminPath("/administrator")).toBe(false);
    expect(isAdminPath("/adminfoo")).toBe(false);
    expect(isAdminPath("/api/adminfoo")).toBe(false);
    expect(isAdminPath("/api/webhook/admin")).toBe(false);
  });
});

describe("storeLocale / storeI18n", () => {
  it("uses the configured store locale and falls back to English", () => {
    state.config.locale = "pl";
    expect(storeLocale()).toBe("pl");
    expect(storeI18n().locale).toBe("pl");

    state.config.locale = "not-a-locale";
    expect(storeLocale()).toBe("en");
    expect(storeI18n().locale).toBe("en");
  });
});

describe("adminLocale", () => {
  it("honors a valid locale cookie over the configured default", () => {
    state.config = { locale: "pl", adminLocale: "it" };
    expect(adminLocale("zh-TW")).toBe("zh-TW");
    expect(adminLocale("bogus")).toBe("it");
    expect(adminLocale(undefined)).toBe("it");
  });

  it("falls back to the configured adminLocale, then the store locale, then English", () => {
    state.config = { locale: "pl", adminLocale: undefined };
    expect(adminLocale(undefined)).toBe("pl");
    expect(adminLocale("toString")).toBe("pl");

    state.config = { locale: "xx", adminLocale: undefined };
    expect(adminLocale(undefined)).toBe("en");
  });
});

describe("requestI18n", () => {
  it("uses the store locale for storefront paths without reading a cookie", () => {
    state.config = { locale: "pl", adminLocale: "it" };
    const { cookies: c, reads } = cookies({ [ADMIN_LOCALE_COOKIE]: "zh-TW" });
    expect(requestI18n("/products", c).locale).toBe("pl");
    expect(reads).toEqual([]);
  });

  it("uses the admin cookie locale on admin paths", () => {
    state.config = { locale: "pl", adminLocale: "it" };
    const { cookies: c, reads } = cookies({ [ADMIN_LOCALE_COOKIE]: "zh-TW" });
    expect(requestI18n("/admin/products", c).locale).toBe("zh-TW");
    expect(reads).toEqual([ADMIN_LOCALE_COOKIE]);

    expect(requestI18n("/api/admin/settings", c).locale).toBe("zh-TW");
  });

  it("falls back to the configured admin locale when the admin cookie is absent or invalid", () => {
    state.config = { locale: "pl", adminLocale: "it" };
    expect(requestI18n("/admin", cookies({}).cookies).locale).toBe("it");
    expect(
      requestI18n("/admin", cookies({ [ADMIN_LOCALE_COOKIE]: "nope" }).cookies)
        .locale,
    ).toBe("it");
  });
});
